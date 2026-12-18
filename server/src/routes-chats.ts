/**
 * Chat/contact routes. Every query is scoped to conversations the
 * requester participates in — no way to read another conversation's
 * metadata or key material.
 */

import { Router, type Response } from 'express';
import type pg from 'pg';
import { requireAuth, type AuthedRequest } from './auth.ts';
import { rateLimit } from './security.ts';
import { inTransaction } from './db.ts';
import { isBlockedEitherWay } from './recovery.ts';
import { isUuid, newUuid } from '@relayview/shared/util';
import type { ServerConfig } from './config.ts';
import type { ChatSummary, PublicKeyBundle } from '@relayview/shared/types';

export async function getChatIfParticipant(
  pool: pg.Pool,
  chatId: string,
  userId: string,
): Promise<{ id: string; user_a: string; user_b: string } | null> {
  const { rows } = await pool.query<{ id: string; user_a: string; user_b: string }>(
    'SELECT id, user_a, user_b FROM chats WHERE id = $1 AND (user_a = $2 OR user_b = $2)',
    [chatId, userId],
  );
  return rows[0] ?? null;
}

export function chatRoutes(pool: pg.Pool, config: ServerConfig): Router {
  const r = Router();

  r.get('/api/chats', requireAuth, async (req: AuthedRequest, res: Response) => {
    const { rows } = await pool.query<{
      chatId: string;
      createdAt: Date;
      peerId: string;
      peerUsername: string;
      peerCreatedAt: Date;
      keyBundle: PublicKeyBundle;
    }>(
      `SELECT c.id AS "chatId", c.created_at AS "createdAt",
              u.id AS "peerId", u.username AS "peerUsername", u.created_at AS "peerCreatedAt",
              kb.bundle AS "keyBundle"
       FROM chats c
       JOIN users u ON u.id = CASE WHEN c.user_a = $1 THEN c.user_b ELSE c.user_a END
       JOIN key_bundles kb ON kb.account_id = u.id
       WHERE c.user_a = $1 OR c.user_b = $1
       ORDER BY c.created_at`,
      [req.user!.id],
    );
    const chats: ChatSummary[] = rows.map((row) => ({
      chatId: row.chatId,
      createdAt: row.createdAt.toISOString(),
      peer: { id: row.peerId, username: row.peerUsername, createdAt: row.peerCreatedAt.toISOString() },
      peerKeyBundle: row.keyBundle,
    }));
    res.json({ chats });
  });

  /** Fresh key bundle for the peer — used to detect changes against the pinned bundle. */
  r.get('/api/chats/:id/keybundle', requireAuth, async (req: AuthedRequest, res: Response) => {
    const chat = await getChatIfParticipant(pool, req.params['id'] ?? '', req.user!.id);
    if (!chat) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    const peerId = chat.user_a === req.user!.id ? chat.user_b : chat.user_a;
    const { rows } = await pool.query<{ bundle: PublicKeyBundle; updated_at: Date }>(
      'SELECT bundle, updated_at FROM key_bundles WHERE account_id = $1',
      [peerId],
    );
    if (!rows[0]) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    res.json({ keyBundle: rows[0].bundle, updatedAt: rows[0].updated_at.toISOString() });
  });

  r.get('/api/chats/:id/read-receipts', requireAuth, async (req: AuthedRequest, res: Response) => {
    const chatId = req.params['id'];
    const userId = req.user!.id;
    if (!isUuid(chatId) || !(await getChatIfParticipant(pool, chatId, userId))) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    const { rows } = await pool.query<{ messageId: string; readAt: Date }>(
      `SELECT message_id AS "messageId", read_at AS "readAt" FROM message_status
       WHERE chat_id = $1 AND sender_id = $2 AND read_at IS NOT NULL`,
      [chatId, userId],
    );
    res.setHeader('Cache-Control', 'no-store');
    res.json({ receipts: rows });
  });


  /**
   * Start a conversation directly by exact username. Usernames are not a
   * public directory — this is exact-match only, rate-limited, and reveals
   * nothing beyond what a successful invite acceptance would. Creates the
   * chat idempotently: re-adding an existing contact returns the same chat.
   */
  r.post(
    '/api/chats',
    requireAuth,
    rateLimit(config.rateLimitInvitesPerMinute, 60_000),
    async (req: AuthedRequest, res: Response) => {
      const { username } = req.body ?? {};
      if (typeof username !== 'string' || username.length < 3 || username.length > 20) {
        res.status(400).json({ error: 'invalid_username' });
        return;
      }
      const uname = username.toLowerCase();
      const { rows: targets } = await pool.query<{ id: string }>(
        'SELECT id FROM users WHERE username = $1',
        [uname],
      );
      const target = targets[0];
      if (!target) {
        res.status(404).json({ error: 'user_not_found' });
        return;
      }
      if (target.id === req.user!.id) {
        res.status(400).json({ error: 'cannot_chat_with_self' });
        return;
      }
      if (await isBlockedEitherWay(pool, req.user!.id, target.id)) {
        res.status(403).json({ error: 'user_blocked' });
        return;
      }
      const [a, b] = [req.user!.id, target.id].sort() as [string, string];
      const chatId = await inTransaction(pool, async (client) => {
        await client.query(
          'INSERT INTO chats (id, user_a, user_b) VALUES ($1, $2, $3) ON CONFLICT (user_a, user_b) DO NOTHING',
          [newUuid(), a, b],
        );
        const { rows } = await client.query<{ id: string }>(
          'SELECT id FROM chats WHERE user_a = $1 AND user_b = $2',
          [a, b],
        );
        return rows[0]!.id;
      });
      const { rows } = await pool.query<{
        chatId: string;
        createdAt: Date;
        peerId: string;
        peerUsername: string;
        peerCreatedAt: Date;
        keyBundle: PublicKeyBundle;
      }>(
        `SELECT c.id AS "chatId", c.created_at AS "createdAt",
                u.id AS "peerId", u.username AS "peerUsername", u.created_at AS "peerCreatedAt",
                kb.bundle AS "keyBundle"
         FROM chats c
         JOIN users u ON u.id = CASE WHEN c.user_a = $1 THEN c.user_b ELSE c.user_a END
         JOIN key_bundles kb ON kb.account_id = u.id
         WHERE c.id = $2`,
        [req.user!.id, chatId],
      );
      const row = rows[0]!;
      const summary: ChatSummary = {
        chatId: row.chatId,
        createdAt: row.createdAt.toISOString(),
        peer: { id: row.peerId, username: row.peerUsername, createdAt: row.peerCreatedAt.toISOString() },
        peerKeyBundle: row.keyBundle,
      };
      res.status(201).json({ chat: summary });
    },
  );

  return r;
}
