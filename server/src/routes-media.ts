/**
 * Encrypted media / file blob routes.
 * Clients encrypt files with a random AES-GCM-256 key before upload and
 * deliver the key + metadata inside an E2EE message envelope. The server
 * stores opaque ciphertext bytes only and enforces chat/group membership.
 */

import express, { Router, type Response } from 'express';
import type pg from 'pg';
import { requireAuth, type AuthedRequest } from './auth.ts';
import { getChatIfParticipant } from './routes-chats.ts';
import { isGroupMember } from './routes-groups.ts';
import { rateLimit } from './security.ts';
import type { ServerConfig } from './config.ts';
import { MAX_MEDIA_BYTES } from '@relayview/shared/types';
import { isUuid, newUuid } from '@relayview/shared/util';

export function mediaRoutes(pool: pg.Pool, config: ServerConfig): Router {
  const r = Router();
  const rawBody = express.raw({
    type: 'application/octet-stream',
    limit: MAX_MEDIA_BYTES + 1024 * 1024, // headroom for AES-GCM tag
  });

  /** Upload an opaque encrypted media/file blob scoped to a chat or group. */
  r.post(
    '/api/media',
    requireAuth,
    rateLimit(config.rateLimitMessagesPerMinute, 60_000),
    rawBody,
    async (req: AuthedRequest, res: Response) => {
      const chatIdHeader = typeof req.headers['x-chat-id'] === 'string' ? req.headers['x-chat-id'] : null;
      const groupIdHeader = typeof req.headers['x-group-id'] === 'string' ? req.headers['x-group-id'] : null;

      if ((!chatIdHeader && !groupIdHeader) || (chatIdHeader && groupIdHeader)) {
        res.status(400).json({ error: 'missing_scope' });
        return;
      }

      if (chatIdHeader) {
        if (!isUuid(chatIdHeader) || !(await getChatIfParticipant(pool, chatIdHeader, req.user!.id))) {
          res.status(404).json({ error: 'not_found' });
          return;
        }
      } else if (groupIdHeader) {
        if (!isUuid(groupIdHeader) || !(await isGroupMember(pool, groupIdHeader, req.user!.id))) {
          res.status(404).json({ error: 'not_found' });
          return;
        }
      }

      const body = req.body;
      if (!Buffer.isBuffer(body) || body.length === 0) {
        res.status(400).json({ error: 'empty_blob' });
        return;
      }
      if (body.length > MAX_MEDIA_BYTES + 64) {
        res.status(413).json({ error: 'file_too_large' });
        return;
      }

      const id = newUuid();
      await pool.query(
        `INSERT INTO media_blobs (id, uploader_id, chat_id, group_id, ciphertext, byte_length)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [id, req.user!.id, chatIdHeader, groupIdHeader, body, body.length],
      );

      res.status(201).json({ mediaId: id, size: body.length });
    },
  );

  /** Download an encrypted media/file blob if requester belongs to its chat or group. */
  r.get('/api/media/:id', requireAuth, async (req: AuthedRequest, res: Response) => {
    const id = req.params['id'] ?? '';
    if (!isUuid(id)) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    const { rows } = await pool.query<{
      uploader_id: string;
      chat_id: string | null;
      group_id: string | null;
      ciphertext: Buffer;
    }>(
      'SELECT uploader_id, chat_id, group_id, ciphertext FROM media_blobs WHERE id = $1',
      [id],
    );
    const row = rows[0];
    if (!row) {
      res.status(404).json({ error: 'not_found' });
      return;
    }

    const userId = req.user!.id;
    let allowed = row.uploader_id === userId;
    if (!allowed && row.chat_id) {
      allowed = !!(await getChatIfParticipant(pool, row.chat_id, userId));
    }
    if (!allowed && row.group_id) {
      allowed = await isGroupMember(pool, row.group_id, userId);
    }
    if (!allowed) {
      res.status(404).json({ error: 'not_found' });
      return;
    }

    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.send(row.ciphertext);
  });

  return r;
}
