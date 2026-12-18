/**
 * Invite routes: one-time, expiring invite links. Only sha256(token) is
 * stored; raw tokens never hit the database or logs.
 */

import { Router, type Response } from 'express';
import type pg from 'pg';
import { requireAuth, type AuthedRequest } from './auth.ts';
import { randomToken, sha256, rateLimit } from './security.ts';
import { inTransaction } from './db.ts';
import { isBlockedEitherWay } from './recovery.ts';
import type { ServerConfig } from './config.ts';
import { newUuid } from '@relayview/shared/util';

export function inviteRoutes(pool: pg.Pool, config: ServerConfig): Router {
  const r = Router();

  r.post('/api/invites', requireAuth, rateLimit(config.rateLimitInvitesPerMinute, 60_000), async (req: AuthedRequest, res: Response) => {
    const token = randomToken(32);
    const { rows } = await pool.query<{ expires_at: Date }>(
      `INSERT INTO invites (token_hash, inviter_id, expires_at)
       VALUES ($1, $2, now() + make_interval(hours => $3))
       RETURNING expires_at`,
      [sha256(token), req.user!.id, config.inviteTtlHours],
    );
    res.json({ token, expiresAt: rows[0]!.expires_at.toISOString() });
  });

  r.get('/api/invites/:token', async (req: AuthedRequest, res: Response) => {
    const { rows } = await pool.query<{ username: string; expires_at: Date }>(
      `SELECT u.username, i.expires_at FROM invites i
       JOIN users u ON u.id = i.inviter_id
       WHERE i.token_hash = $1 AND i.used_at IS NULL AND i.expires_at > now()`,
      [sha256(req.params['token'] ?? '')],
    );
    if (!rows[0]) {
      res.status(404).json({ error: 'invite_invalid' });
      return;
    }
    res.json({ inviterUsername: rows[0].username, expiresAt: rows[0].expires_at.toISOString() });
  });

  r.post('/api/invites/:token/accept', requireAuth, async (req: AuthedRequest, res: Response) => {
    const tokenHash = sha256(req.params['token'] ?? '');
    const result = await inTransaction(pool, async (client) => {
      const { rows } = await client.query<{
        token_hash: Buffer;
        inviter_id: string;
        used_at: Date | null;
        expires_at: Date;
      }>('SELECT * FROM invites WHERE token_hash = $1 FOR UPDATE', [tokenHash]);

      const invite = rows[0];
      if (!invite || invite.used_at || invite.expires_at.getTime() <= Date.now()) {
        return { error: 'invite_invalid' as const };
      }
      if (invite.inviter_id === req.user!.id) {
        return { error: 'cannot_accept_own_invite' as const };
      }

      const [a, b] = [invite.inviter_id, req.user!.id].sort() as [string, string];
      const chatId = newUuid();
      await client.query(
        `INSERT INTO chats (id, user_a, user_b) VALUES ($1, $2, $3)
         ON CONFLICT (user_a, user_b) DO NOTHING`,
        [chatId, a, b],
      );
      const chat = await client.query<{ id: string; created_at: Date }>(
        'SELECT id, created_at FROM chats WHERE user_a = $1 AND user_b = $2',
        [a, b],
      );
      await client.query('UPDATE invites SET used_at = now(), used_by = $1 WHERE token_hash = $2', [
        req.user!.id,
        tokenHash,
      ]);
      return { chatId: chat.rows[0]!.id, inviterId: invite.inviter_id };
    });

    if ('error' in result) {
      res.status(result.error === 'invite_invalid' ? 404 : 400).json({ error: result.error });
      return;
    }

    // inviter details + key bundle for the acceptor's contact list
    const { rows } = await pool.query(
      `SELECT u.id, u.username, u.created_at AS "createdAt", kb.bundle AS "keyBundle"
       FROM users u JOIN key_bundles kb ON kb.account_id = u.id WHERE u.id = $1`,
      [result.inviterId],
    );
    const inviter = rows[0];
    res.json({
      chatId: result.chatId,
      peer: inviter,
    });
  });

  return r;
}
