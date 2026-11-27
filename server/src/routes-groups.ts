/**
 * End-to-end encrypted group chat routes (Sender Keys).
 * The server coordinates group membership, stores pairwise-wrapped
 * sender keys, and queues opaque ciphertext envelopes — never plaintext
 * or unwrapped group keys.
 */

import { Router, type Response } from 'express';
import type pg from 'pg';
import { requireAuth, type AuthedRequest } from './auth.ts';
import { inTransaction } from './db.ts';
import { emitToUser, isUserOnline, type Io } from './realtime.ts';
import { isNonEmptyString, rateLimit, USERNAME_RE } from './security.ts';
import type { ServerConfig } from './config.ts';
import { validateEnvelope } from '@relayview/shared/envelope';
import type {
  GroupEnvelope,
  GroupMember,
  GroupSummary,
  PublicKeyBundle,
  WrappedSenderKey,
} from '@relayview/shared/types';
import { isUuid, newUuid } from '@relayview/shared/util';

export async function isGroupMember(pool: pg.Pool, groupId: string, userId: string): Promise<boolean> {
  const { rows } = await pool.query<{ ok: number }>(
    'SELECT 1 AS ok FROM group_members WHERE group_id = $1 AND user_id = $2',
    [groupId, userId],
  );
  return rows.length > 0;
}

export async function getGroupMemberIds(pool: pg.Pool, groupId: string): Promise<string[]> {
  const { rows } = await pool.query<{ user_id: string }>(
    'SELECT user_id FROM group_members WHERE group_id = $1',
    [groupId],
  );
  return rows.map((r) => r.user_id);
}

async function loadGroupSummary(pool: pg.Pool, groupId: string): Promise<GroupSummary | null> {
  const { rows: groups } = await pool.query<{
    id: string;
    name: string;
    created_by: string;
    created_at: Date;
  }>('SELECT id, name, created_by, created_at FROM groups WHERE id = $1', [groupId]);
  const g = groups[0];
  if (!g) return null;

  const { rows: memberRows } = await pool.query<{
    userId: string;
    username: string;
    userCreatedAt: Date;
    role: 'admin' | 'member';
    joinedAt: Date;
    keyBundle: PublicKeyBundle;
  }>(
    `SELECT u.id AS "userId", u.username, u.created_at AS "userCreatedAt",
            gm.role, gm.joined_at AS "joinedAt", kb.bundle AS "keyBundle"
     FROM group_members gm
     JOIN users u ON u.id = gm.user_id
     JOIN key_bundles kb ON kb.account_id = u.id
     WHERE gm.group_id = $1
     ORDER BY gm.joined_at`,
    [groupId],
  );

  const members: GroupMember[] = memberRows.map((m) => ({
    user: { id: m.userId, username: m.username, createdAt: m.userCreatedAt.toISOString() },
    keyBundle: m.keyBundle,
    role: m.role,
    joinedAt: m.joinedAt.toISOString(),
  }));

  return {
    groupId: g.id,
    name: g.name,
    createdBy: g.created_by,
    createdAt: g.created_at.toISOString(),
    members,
  };
}

export function groupRoutes(pool: pg.Pool, config: ServerConfig, io: Io): Router {
  const r = Router();

  /** List all groups the authenticated user belongs to. */
  r.get('/api/groups', requireAuth, async (req: AuthedRequest, res: Response) => {
    const { rows } = await pool.query<{ group_id: string }>(
      `SELECT gm.group_id
       FROM group_members gm
       JOIN groups g ON g.id = gm.group_id
       WHERE gm.user_id = $1
       ORDER BY g.created_at`,
      [req.user!.id],
    );
    const groups: GroupSummary[] = [];
    for (const row of rows) {
      const summary = await loadGroupSummary(pool, row.group_id);
      if (summary) groups.push(summary);
    }
    res.json({ groups });
  });

  /** Create a new encrypted group with initial members by exact username. */
  r.post(
    '/api/groups',
    requireAuth,
    rateLimit(config.rateLimitInvitesPerMinute, 60_000),
    async (req: AuthedRequest, res: Response) => {
      const { name, memberUsernames } = req.body ?? {};
      if (!isNonEmptyString(name, 80) || name.trim().length === 0) {
        res.status(400).json({ error: 'invalid_group_name' });
        return;
      }
      const rawNames: string[] = Array.isArray(memberUsernames)
        ? memberUsernames.filter((u): u is string => typeof u === 'string').map((u) => u.trim().toLowerCase())
        : [];
      const uniqueNames = [...new Set(rawNames)].filter((u) => USERNAME_RE.test(u));

      const memberIds = new Set<string>([req.user!.id]);
      if (uniqueNames.length > 0) {
        const { rows: found } = await pool.query<{ id: string; username: string }>(
          'SELECT id, username FROM users WHERE username = ANY($1::text[])',
          [uniqueNames],
        );
        for (const u of found) memberIds.add(u.id);
      }

      if (memberIds.size < 2) {
        res.status(400).json({ error: 'need_at_least_one_member' });
        return;
      }

      const groupId = newUuid();
      await inTransaction(pool, async (client) => {
        await client.query(
          'INSERT INTO groups (id, name, created_by) VALUES ($1, $2, $3)',
          [groupId, name.trim(), req.user!.id],
        );
        for (const uid of memberIds) {
          await client.query(
            'INSERT INTO group_members (group_id, user_id, role) VALUES ($1, $2, $3)',
            [groupId, uid, uid === req.user!.id ? 'admin' : 'member'],
          );
        }
      });

      const summary = (await loadGroupSummary(pool, groupId))!;
      for (const uid of memberIds) {
        emitToUser(io, uid, 'group:updated', { groupId });
      }
      res.status(201).json({ group: summary });
    },
  );

  /** Add a member to a group by exact username. */
  r.post(
    '/api/groups/:id/members',
    requireAuth,
    rateLimit(config.rateLimitInvitesPerMinute, 60_000),
    async (req: AuthedRequest, res: Response) => {
      const groupId = req.params['id'] ?? '';
      if (!isUuid(groupId) || !(await isGroupMember(pool, groupId, req.user!.id))) {
        res.status(404).json({ error: 'not_found' });
        return;
      }
      const { username } = req.body ?? {};
      if (typeof username !== 'string' || !USERNAME_RE.test(username.trim().toLowerCase())) {
        res.status(400).json({ error: 'invalid_username' });
        return;
      }
      const { rows } = await pool.query<{ id: string }>(
        'SELECT id FROM users WHERE username = $1',
        [username.trim().toLowerCase()],
      );
      const target = rows[0];
      if (!target) {
        res.status(404).json({ error: 'user_not_found' });
        return;
      }
      await pool.query(
        'INSERT INTO group_members (group_id, user_id, role) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
        [groupId, target.id, 'member'],
      );
      const summary = (await loadGroupSummary(pool, groupId))!;
      for (const m of summary.members) {
        emitToUser(io, m.user.id, 'group:updated', { groupId });
      }
      res.json({ group: summary });
    },
  );

  /** Leave a group. Cleans up queued deliveries and wrapped keys for the leaving user. */
  r.delete('/api/groups/:id/members/me', requireAuth, async (req: AuthedRequest, res: Response) => {
    const groupId = req.params['id'] ?? '';
    if (!isUuid(groupId) || !(await isGroupMember(pool, groupId, req.user!.id))) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    const remainingIds = await inTransaction(pool, async (client) => {
      await client.query('DELETE FROM group_queue_messages WHERE group_id = $1 AND recipient_id = $2', [
        groupId,
        req.user!.id,
      ]);
      await client.query('DELETE FROM group_sender_keys WHERE group_id = $1 AND (sender_id = $2 OR recipient_id = $2)', [
        groupId,
        req.user!.id,
      ]);
      await client.query('DELETE FROM group_members WHERE group_id = $1 AND user_id = $2', [
        groupId,
        req.user!.id,
      ]);
      const { rows } = await client.query<{ user_id: string }>(
        'SELECT user_id FROM group_members WHERE group_id = $1',
        [groupId],
      );
      if (rows.length === 0) {
        await client.query('DELETE FROM groups WHERE id = $1', [groupId]);
      }
      return rows.map((row) => row.user_id);
    });

    for (const uid of remainingIds) {
      emitToUser(io, uid, 'group:updated', { groupId });
    }
    res.json({ ok: true });
  });

  /** Fetch all pairwise-wrapped sender keys addressed to this member for a group. */
  r.get('/api/groups/:id/keys', requireAuth, async (req: AuthedRequest, res: Response) => {
    const groupId = req.params['id'] ?? '';
    if (!isUuid(groupId) || !(await isGroupMember(pool, groupId, req.user!.id))) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    const { rows } = await pool.query<{
      group_id: string;
      sender_id: string;
      recipient_id: string;
      key_version: number;
      iv_b64: string;
      ct_b64: string;
      created_at: Date;
    }>(
      `SELECT group_id, sender_id, recipient_id, key_version, iv_b64, ct_b64, created_at
       FROM group_sender_keys
       WHERE group_id = $1 AND recipient_id = $2
       ORDER BY key_version ASC`,
      [groupId, req.user!.id],
    );
    const keys: WrappedSenderKey[] = rows.map((row) => ({
      groupId: row.group_id,
      senderId: row.sender_id,
      recipientId: row.recipient_id,
      keyVersion: row.key_version,
      ivB64: row.iv_b64,
      ctB64: row.ct_b64,
      createdAt: row.created_at.toISOString(),
    }));
    res.json({ keys });
  });

  /** Upload wrapped sender keys for group members (senderId must match session user). */
  r.post('/api/groups/:id/keys', requireAuth, async (req: AuthedRequest, res: Response) => {
    const groupId = req.params['id'] ?? '';
    if (!isUuid(groupId) || !(await isGroupMember(pool, groupId, req.user!.id))) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    const rawKeys = req.body?.keys;
    if (!Array.isArray(rawKeys) || rawKeys.length === 0 || rawKeys.length > 200) {
      res.status(400).json({ error: 'invalid_keys' });
      return;
    }
    const members = new Set(await getGroupMemberIds(pool, groupId));
    const validated: WrappedSenderKey[] = [];
    for (const item of rawKeys) {
      if (
        typeof item !== 'object' ||
        item === null ||
        !isUuid(item.recipientId) ||
        !members.has(item.recipientId) ||
        typeof item.keyVersion !== 'number' ||
        !Number.isInteger(item.keyVersion) ||
        item.keyVersion < 1 ||
        !isNonEmptyString(item.ivB64, 128) ||
        !isNonEmptyString(item.ctB64, 512)
      ) {
        res.status(400).json({ error: 'invalid_key_entry' });
        return;
      }
      validated.push({
        groupId,
        senderId: req.user!.id,
        recipientId: item.recipientId,
        keyVersion: item.keyVersion,
        ivB64: item.ivB64,
        ctB64: item.ctB64,
      });
    }

    await inTransaction(pool, async (client) => {
      for (const k of validated) {
        await client.query(
          `INSERT INTO group_sender_keys (group_id, sender_id, recipient_id, key_version, iv_b64, ct_b64)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (group_id, sender_id, recipient_id, key_version)
           DO UPDATE SET iv_b64 = EXCLUDED.iv_b64, ct_b64 = EXCLUDED.ct_b64`,
          [k.groupId, k.senderId, k.recipientId, k.keyVersion, k.ivB64, k.ctB64],
        );
      }
    });

    for (const k of validated) {
      if (k.recipientId !== req.user!.id) {
        emitToUser(io, k.recipientId, 'group:key', k);
      }
    }
    res.json({ ok: true });
  });

  /** Accept one encrypted group envelope and fan out ciphertext delivery to members. */
  r.post(
    '/api/groups/:id/messages',
    requireAuth,
    rateLimit(config.rateLimitMessagesPerMinute, 60_000),
    async (req: AuthedRequest, res: Response) => {
      const groupId = req.params['id'] ?? '';
      if (!isUuid(groupId) || !(await isGroupMember(pool, groupId, req.user!.id))) {
        res.status(404).json({ error: 'not_found' });
        return;
      }
      const parsed = validateEnvelope(req.body?.envelope);
      const keyVersion = req.body?.keyVersion;
      if (!parsed.ok || typeof keyVersion !== 'number' || !Number.isInteger(keyVersion) || keyVersion < 1) {
        res.status(400).json({ error: 'invalid_envelope' });
        return;
      }
      const env: GroupEnvelope = { ...parsed.envelope, keyVersion };
      if (env.senderId !== req.user!.id || env.chatId !== groupId) {
        res.status(403).json({ error: 'sender_conversation_mismatch' });
        return;
      }

      const memberIds = await getGroupMemberIds(pool, groupId);
      const recipients = memberIds.filter((uid) => uid !== req.user!.id);
      const acceptedAt = new Date();
      const expiresAt = new Date(acceptedAt.getTime() + config.queueTtlHours * 3600 * 1000);

      await inTransaction(pool, async (client) => {
        for (const recipientId of recipients) {
          await client.query(
            `INSERT INTO group_queue_messages
               (message_id, group_id, sender_id, recipient_id, key_version, envelope, accepted_at, expires_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
             ON CONFLICT (message_id, recipient_id) DO NOTHING`,
            [env.messageId, groupId, req.user!.id, recipientId, keyVersion, JSON.stringify(env), acceptedAt, expiresAt],
          );
        }
      });

      for (const recipientId of recipients) {
        if (isUserOnline(io, recipientId)) {
          emitToUser(io, recipientId, 'group:message', {
            envelope: env,
            acceptedAt: acceptedAt.toISOString(),
          });
        }
      }

      res.json({
        messageId: env.messageId,
        acceptedAt: acceptedAt.toISOString(),
        expiresAt: expiresAt.toISOString(),
      });
    },
  );

  /** Pending queued group messages for this user (offline catch-up). */
  r.get('/api/groups/messages/pending', requireAuth, async (req: AuthedRequest, res: Response) => {
    const { rows } = await pool.query<{ envelope: GroupEnvelope; accepted_at: Date }>(
      `SELECT envelope, accepted_at
       FROM group_queue_messages
       WHERE recipient_id = $1 AND expires_at > now()
       ORDER BY accepted_at ASC`,
      [req.user!.id],
    );
    res.json({
      messages: rows.map((row) => ({
        envelope: row.envelope,
        acceptedAt: row.accepted_at.toISOString(),
      })),
    });
  });

  /** Acknowledge receipt & local persistence of a group message; deletes queued copy. */
  r.post('/api/groups/messages/ack', requireAuth, async (req: AuthedRequest, res: Response) => {
    const messageId = req.body?.messageId;
    if (!isUuid(messageId)) {
      res.status(400).json({ error: 'invalid_input' });
      return;
    }
    await pool.query(
      'DELETE FROM group_queue_messages WHERE message_id = $1 AND recipient_id = $2',
      [messageId, req.user!.id],
    );
    res.json({ ok: true });
  });

  return r;
}
