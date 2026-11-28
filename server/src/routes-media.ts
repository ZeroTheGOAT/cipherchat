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
import { emitToUser, type Io } from './realtime.ts';
import { rateLimit } from './security.ts';
import type { ServerConfig } from './config.ts';
import { MAX_MEDIA_BYTES } from '@relayview/shared/types';
import { isUuid, newUuid } from '@relayview/shared/util';

export function mediaRoutes(pool: pg.Pool, config: ServerConfig, io: Io): Router {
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
      const viewOnce = req.headers['x-view-once'] === '1';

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
        `INSERT INTO media_blobs (id, uploader_id, chat_id, group_id, ciphertext, byte_length, view_once)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [id, req.user!.id, chatIdHeader, groupIdHeader, body, body.length, viewOnce],
      );

      res.status(201).json({ mediaId: id, size: body.length });
    },
  );

  async function findReadableMedia(req: AuthedRequest) {
    const id = req.params['id'] ?? '';
    if (!isUuid(id)) return null;
    const { rows } = await pool.query<{
      id: string;
      uploader_id: string;
      chat_id: string | null;
      group_id: string | null;
      view_once: boolean;
    }>(
      'SELECT id, uploader_id, chat_id, group_id, view_once FROM media_blobs WHERE id = $1',
      [id],
    );
    const row = rows[0];
    if (!row) return null;

    const userId = req.user!.id;
    if (row.uploader_id === userId) return row;
    if (row.chat_id && await getChatIfParticipant(pool, row.chat_id, userId)) return row;
    if (row.group_id && await isGroupMember(pool, row.group_id, userId)) return row;
    return null;
  }

  r.get('/api/media/:id', requireAuth, async (req: AuthedRequest, res: Response) => {
    const media = await findReadableMedia(req);
    if (!media || media.view_once) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    const { rows } = await pool.query<{ ciphertext: Buffer }>('SELECT ciphertext FROM media_blobs WHERE id = $1', [media.id]);
    if (!rows[0]) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    res.type('application/octet-stream').set('Cache-Control', 'private, max-age=86400').send(rows[0].ciphertext);
  });

  r.get(['/api/media/:id/view', '/api/media/:id/listen'], requireAuth, async (req: AuthedRequest, res: Response) => {
    const media = await findReadableMedia(req);
    const listening = /\/listen\/?$/i.test(req.path);
    res.setHeader('Cache-Control', 'no-store');
    if (!media || media.view_once === listening) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    const userId = req.user!.id;
    const { rowCount } = await pool.query(
      'SELECT 1 FROM media_views WHERE media_id = $1 AND (user_id = $2 OR $3) LIMIT 1',
      [media.id, userId, media.uploader_id === userId],
    );
    res.json(listening ? { listened: !!rowCount } : { opened: !!rowCount });
  });

  r.post('/api/media/:id/listen', requireAuth, async (req: AuthedRequest, res: Response) => {
    const media = await findReadableMedia(req);
    const userId = req.user!.id;
    res.setHeader('Cache-Control', 'no-store');
    if (!media || media.view_once || media.uploader_id === userId) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    // View-once claims and playback receipts apply to disjoint sets of media.
    const { rowCount } = await pool.query(
      'INSERT INTO media_views (media_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
      [media.id, userId],
    );
    if (rowCount) {
      emitToUser(io, media.uploader_id, 'media:listened', { mediaId: media.id });
      emitToUser(io, userId, 'media:listened', { mediaId: media.id });
    }
    res.json({ listened: true });
  });

  r.post('/api/media/:id/view', requireAuth, async (req: AuthedRequest, res: Response) => {
    const media = await findReadableMedia(req);
    const userId = req.user!.id;
    res.setHeader('Cache-Control', 'no-store');
    if (!media?.view_once || media.uploader_id === userId) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    const { rows } = await pool.query<{ ciphertext: Buffer }>(
      `WITH claimed AS (
         INSERT INTO media_views (media_id, user_id)
         SELECT id, $2 FROM media_blobs WHERE id = $1 AND view_once
         ON CONFLICT DO NOTHING RETURNING media_id
       )
       SELECT b.ciphertext FROM media_blobs b JOIN claimed c ON c.media_id = b.id`,
      [media.id, userId],
    );
    if (!rows[0]) {
      res.status(410).json({ error: 'already_opened' });
      return;
    }
    emitToUser(io, media.uploader_id, 'media:viewed', { mediaId: media.id });
    emitToUser(io, userId, 'media:viewed', { mediaId: media.id });
    res.type('application/octet-stream').send(rows[0].ciphertext);
  });

  return r;
}
