/**
 * Message relay routes: ciphertext intake, offline retrieval,
 * acknowledgement and the sender-scoped Relay View status endpoint.
 * The server never sees plaintext — it validates envelope structure,
 * conversation membership and the session/sender binding only.
 */

import { Router, type Response } from 'express';
import type pg from 'pg';
import { requireAuth, type AuthedRequest } from './auth.ts';
import { validateEnvelope } from '@relayview/shared/envelope';
import type { RelayStatus, SendMessageResult } from '@relayview/shared/types';
import { acknowledgeMessage, enqueueMessage, getPendingForRecipient, getRelayStatus } from './queue.ts';
import { getChatIfParticipant } from './routes-chats.ts';
import { emitToUser, isUserOnline, type Io } from './realtime.ts';
import { isBlockedEitherWay } from './recovery.ts';
import { rateLimit } from './security.ts';
import type { ServerConfig } from './config.ts';
import { isUuid } from '@relayview/shared/util';

function toRelayStatusPayload(s: {
  messageId: string;
  state: 'delivered' | 'expired';
  clearedAt: Date;
  recipientSavedAt: Date | null;
}): RelayStatus {
  return {
    messageId: s.messageId,
    state: s.state,
    queueDeadline: null,
    clearedAt: s.clearedAt.toISOString(),
    recipientSavedAt: s.recipientSavedAt ? s.recipientSavedAt.toISOString() : null,
    checkedAt: new Date().toISOString(),
  };
}

export function messageRoutes(pool: pg.Pool, config: ServerConfig, io: Io): Router {
  const r = Router();

  /** Accept a ciphertext envelope for delivery. Idempotent on message id + identical envelope. */
  r.post('/api/chats/:id/messages', requireAuth, rateLimit(config.rateLimitMessagesPerMinute, 60_000), async (req: AuthedRequest, res: Response) => {
    const chatId = req.params['id'] ?? '';
    if (!isUuid(chatId)) {
      res.status(404).json({ error: 'not_found' });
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

    // session must match the claimed sender, and the envelope must belong to this conversation
    if (env.senderId !== req.user!.id || env.chatId !== chatId) {
      res.status(403).json({ error: 'sender_conversation_mismatch' });
      return;
    }

    const recipientId = chat.user_a === req.user!.id ? chat.user_b : chat.user_a;
    if (await isBlockedEitherWay(pool, req.user!.id, recipientId)) {
      res.status(403).json({ error: 'user_blocked' });
      return;
    }
    try {
      const { row, deduplicated } = await enqueueMessage(pool, {
        messageId: env.messageId,
        chatId,
        senderId: req.user!.id,
        recipientId,
        envelope: env,
        ttlHours: config.queueTtlHours,
      });

      // push to a live recipient — after the insert has committed
      let pushed = false;
      if (!deduplicated && isUserOnline(io, recipientId)) {
        emitToUser(io, recipientId, 'message:new', {
          envelope: env,
          acceptedAt: row.accepted_at.toISOString(),
        });
        pushed = true;
      }

      const result: SendMessageResult = {
        messageId: env.messageId,
        acceptedAt: row.accepted_at.toISOString(),
        expiresAt: row.expires_at.toISOString(),
        deduplicated,
        pushedToRecipient: pushed,
      };
      res.json(result);
    } catch (err) {
      if ((err as { code?: string }).code === 'ID_CONFLICT') {
        res.status(409).json({ error: 'message_id_conflict' });
        return;
      }
      throw err;
    }
  });

  /** Queued envelopes awaiting this recipient (offline delivery catch-up). */
  r.get('/api/messages/pending', requireAuth, async (req: AuthedRequest, res: Response) => {
    const pending = await getPendingForRecipient(pool, req.user!.id);
    res.json({
      messages: pending.map((p) => ({
        envelope: p.envelope,
        acceptedAt: p.acceptedAt.toISOString(),
      })),
    });
  });

  /**
   * Recipient acknowledgement. The client must ack ONLY after validation,
   * successful decryption and local persistence. The terminal state and
   * the queue deletion commit in one transaction; expiry wins races.
   */
  r.post('/api/messages/ack', requireAuth, async (req: AuthedRequest, res: Response) => {
    const messageId = req.body?.messageId;
    if (!isUuid(messageId)) {
      res.status(400).json({ error: 'invalid_input' });
      return;
    }
    const outcome = await acknowledgeMessage(pool, messageId, req.user!.id, config.statusTtlHours);

    switch (outcome.kind) {
      case 'not_found':
      case 'not_recipient':
        res.status(404).json({ error: 'not_found' });
        return;
      case 'delivered':
      case 'expired_late_ack':
      case 'already_terminal': {
        // notify the sender after the transaction has committed
        emitToUser(io, outcome.status.senderId, 'message:status', toRelayStatusPayload(outcome.status));
        res.json({ state: outcome.status.state, kind: outcome.kind });
        return;
      }
    }
  });

  /**
   * Relay View status. Sender-scoped: anyone else — including the
   * recipient and conversation outsiders — gets a plain 404.
   */
  r.get('/api/messages/:messageId/relay-status', requireAuth, async (req: AuthedRequest, res: Response) => {
    const messageId = req.params['messageId'] ?? '';
    if (!isUuid(messageId)) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    const status = await getRelayStatus(pool, messageId, req.user!.id, config.statusTtlHours);
    if (!status) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    res.json(status);
  });

  return r;
}
