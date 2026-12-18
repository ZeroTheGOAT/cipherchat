/**
 * Time-Locked Messaging with Real-Time Read Verification.
 *
 * Server enforces unlock_at and expires_at:
 *  - Recipient cannot fetch ciphertext before unlock_at.
 *  - Opening after unlock_at records opened_at and immediately notifies sender via Socket.IO.
 *  - Unopened messages past expires_at are marked expired and notify sender via Socket.IO.
 */

import { Router, type Response } from 'express';
import type pg from 'pg';
import { validateEnvelope, type Envelope } from '@relayview/shared/envelope';
import type { TimeLockRecord, TimeLockState } from '@relayview/shared/types';
import { isUuid } from '@relayview/shared/util';
import { requireAuth, type AuthedRequest } from './auth.ts';
import type { ServerConfig } from './config.ts';
import { getChatIfParticipant } from './routes-chats.ts';
import { emitToUser, type Io } from './realtime.ts';
import { isBlockedEitherWay } from './recovery.ts';

interface TimeLockRow {
  message_id: string;
  chat_id: string;
  sender_id: string;
  recipient_id: string;
  envelope: Envelope;
  unlock_at: Date;
  expires_at: Date | null;
  opened_at: Date | null;
  expired_at: Date | null;
  created_at: Date;
}

function computeState(row: TimeLockRow, nowMs = Date.now()): TimeLockState {
  if (row.opened_at) return 'opened';
  if (row.expired_at) return 'expired';
  if (row.expires_at && row.expires_at.getTime() <= nowMs) return 'expired';
  if (row.unlock_at.getTime() > nowMs) return 'locked';
  return 'unlocked';
}

function toRecord(row: TimeLockRow, viewerId: string, includeEnvelopeForUnlocked = false): TimeLockRecord {
  const state = computeState(row);
  const canSeeEnvelope =
    row.sender_id === viewerId ||
    state === 'opened' ||
    (includeEnvelopeForUnlocked && state === 'unlocked');

  return {
    messageId: row.message_id,
    chatId: row.chat_id,
    senderId: row.sender_id,
    recipientId: row.recipient_id,
    unlockAt: row.unlock_at.toISOString(),
    expiresAt: row.expires_at ? row.expires_at.toISOString() : null,
    openedAt: row.opened_at ? row.opened_at.toISOString() : null,
    expiredAt: row.expired_at ? row.expired_at.toISOString() : null,
    createdAt: row.created_at.toISOString(),
    state,
    ...(canSeeEnvelope ? { envelope: row.envelope } : {}),
  };
}

/** Sweep expired unopened time-locked messages and notify their senders. */
export async function sweepExpiredTimeLocks(pool: pg.Pool, io: Io): Promise<number> {
  const { rows } = await pool.query<{
    message_id: string;
    chat_id: string;
    sender_id: string;
    recipient_id: string;
    expired_at: Date;
  }>(
    `UPDATE timelocked_messages
     SET expired_at = now()
     WHERE opened_at IS NULL
       AND expired_at IS NULL
       AND expires_at IS NOT NULL
       AND expires_at <= now()
     RETURNING message_id, chat_id, sender_id, recipient_id, expired_at`,
  );

  for (const row of rows) {
    const payload = {
      messageId: row.message_id,
      chatId: row.chat_id,
      event: 'expired' as const,
      expiredAt: row.expired_at.toISOString(),
      senderId: row.sender_id,
    };
    emitToUser(io, row.sender_id, 'timelock:update', payload);
    emitToUser(io, row.recipient_id, 'timelock:update', payload);
  }
  return rows.length;
}

export function timeLockRoutes(pool: pg.Pool, _config: ServerConfig, io: Io): Router {
  const r = Router();

  /** Create a time-locked encrypted message in a 1:1 chat. */
  r.post('/api/chats/:chatId/timelock', requireAuth, async (req: AuthedRequest, res: Response) => {
    const chatId = req.params['chatId'] ?? '';
    if (!isUuid(chatId)) {
      res.status(400).json({ error: 'invalid_input' });
      return;
    }
    const chat = await getChatIfParticipant(pool, chatId, req.user!.id);
    if (!chat) {
      res.status(404).json({ error: 'not_found' });
      return;
    }

    const parsed = validateEnvelope(req.body?.envelope);
    if (!parsed.ok) {
      res.status(400).json({ error: 'invalid_envelope', detail: parsed.error });
      return;
    }
    const env = parsed.envelope;
    if (env.senderId !== req.user!.id || env.chatId !== chatId) {
      res.status(403).json({ error: 'sender_conversation_mismatch' });
      return;
    }

    const unlockAtRaw = req.body?.unlockAt;
    const expiresAtRaw = req.body?.expiresAt;
    if (typeof unlockAtRaw !== 'string') {
      res.status(400).json({ error: 'invalid_unlock_time' });
      return;
    }
    const unlockAt = new Date(unlockAtRaw);
    if (Number.isNaN(unlockAt.getTime())) {
      res.status(400).json({ error: 'invalid_unlock_time' });
      return;
    }

    let expiresAt: Date | null = null;
    if (expiresAtRaw !== undefined && expiresAtRaw !== null && expiresAtRaw !== '') {
      if (typeof expiresAtRaw !== 'string') {
        res.status(400).json({ error: 'invalid_expiry_time' });
        return;
      }
      expiresAt = new Date(expiresAtRaw);
      if (Number.isNaN(expiresAt.getTime()) || expiresAt.getTime() <= unlockAt.getTime()) {
        res.status(400).json({ error: 'expiry_must_be_after_unlock' });
        return;
      }
    }

    const recipientId = chat.user_a === req.user!.id ? chat.user_b : chat.user_a;
    if (await isBlockedEitherWay(pool, req.user!.id, recipientId)) {
      res.status(403).json({ error: 'user_blocked' });
      return;
    }

    const { rows } = await pool.query<TimeLockRow>(
      `INSERT INTO timelocked_messages (message_id, chat_id, sender_id, recipient_id, envelope, unlock_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (message_id) DO NOTHING
       RETURNING *`,
      [env.messageId, chatId, req.user!.id, recipientId, JSON.stringify(env), unlockAt, expiresAt],
    );
    const row = rows[0];
    if (!row) {
      res.status(409).json({ error: 'message_id_conflict' });
      return;
    }

    // Notify recipient immediately (metadata only — no ciphertext released until unlock_at!)
    emitToUser(io, recipientId, 'timelock:update', {
      messageId: row.message_id,
      chatId: row.chat_id,
      event: 'created',
      unlockAt: row.unlock_at.toISOString(),
      expiresAt: row.expires_at ? row.expires_at.toISOString() : null,
      senderId: row.sender_id,
    });

    res.status(201).json({ timeLock: toRecord(row, req.user!.id) });
  });

  /** List all time-locked messages for the current user (sender or recipient). */
  r.get('/api/timelocks', requireAuth, async (req: AuthedRequest, res: Response) => {
    await sweepExpiredTimeLocks(pool, io);
    const chatId = typeof req.query['chatId'] === 'string' && isUuid(req.query['chatId'])
      ? req.query['chatId']
      : null;

    const { rows } = await pool.query<TimeLockRow>(
      chatId
        ? `SELECT * FROM timelocked_messages
           WHERE chat_id = $1 AND (sender_id = $2 OR recipient_id = $2)
           ORDER BY created_at ASC`
        : `SELECT * FROM timelocked_messages
           WHERE sender_id = $1 OR recipient_id = $1
           ORDER BY created_at ASC`,
      chatId ? [chatId, req.user!.id] : [req.user!.id],
    );

    res.json({ timeLocks: rows.map((row) => toRecord(row, req.user!.id)) });
  });

  /**
   * Recipient opens a time-locked message once unlock_at has passed.
   * Records opened_at and immediately notifies the sender in real time.
   */
  r.post('/api/timelocks/:messageId/open', requireAuth, async (req: AuthedRequest, res: Response) => {
    const messageId = req.params['messageId'] ?? '';
    if (!isUuid(messageId)) {
      res.status(400).json({ error: 'invalid_input' });
      return;
    }

    const { rows } = await pool.query<TimeLockRow>(
      'SELECT * FROM timelocked_messages WHERE message_id = $1 AND recipient_id = $2',
      [messageId, req.user!.id],
    );
    const row = rows[0];
    if (!row) {
      res.status(404).json({ error: 'not_found' });
      return;
    }

    const now = Date.now();
    if (row.unlock_at.getTime() > now) {
      res.status(403).json({
        error: 'still_locked',
        unlockAt: row.unlock_at.toISOString(),
      });
      return;
    }

    if (!row.opened_at && (row.expired_at || (row.expires_at && row.expires_at.getTime() <= now))) {
      if (!row.expired_at) {
        const { rows: expRows } = await pool.query<{ expired_at: Date }>(
          'UPDATE timelocked_messages SET expired_at = now() WHERE message_id = $1 AND expired_at IS NULL RETURNING expired_at',
          [messageId],
        );
        const expiredAt = (expRows[0]?.expired_at ?? new Date()).toISOString();
        emitToUser(io, row.sender_id, 'timelock:update', {
          messageId: row.message_id,
          chatId: row.chat_id,
          event: 'expired',
          expiredAt,
          senderId: row.sender_id,
        });
      }
      res.status(410).json({ error: 'expired' });
      return;
    }

    const wasAlreadyOpened = !!row.opened_at;
    let updated = row;
    if (!wasAlreadyOpened) {
      const { rows: updRows } = await pool.query<TimeLockRow>(
        'UPDATE timelocked_messages SET opened_at = now() WHERE message_id = $1 RETURNING *',
        [messageId],
      );
      updated = updRows[0]!;
      emitToUser(io, updated.sender_id, 'timelock:update', {
        messageId: updated.message_id,
        chatId: updated.chat_id,
        event: 'opened',
        openedAt: updated.opened_at!.toISOString(),
        senderId: updated.sender_id,
      });
    }

    res.json({
      envelope: updated.envelope,
      timeLock: toRecord(updated, req.user!.id, true),
    });
  });

  return r;
}
