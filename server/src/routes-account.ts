/**
 * Account routes: signup, login, logout, recovery keys, privacy settings,
 * blocked contacts, device/session management, key bundle management.
 */

import { Router, type Response } from 'express';
import type pg from 'pg';
import type { BlockedUser, DeviceSession, SessionUser } from '@relayview/shared/types';
import {
  createSession,
  destroySession,
  hashPassword,
  requireAuth,
  verifyPassword,
  type AuthedRequest,
} from './auth.ts';
import {
  auditLog,
  clearSessionCookieValue,
  isNonEmptyString,
  rateLimit,
  sessionCookieValue,
  sha256,
  USERNAME_RE,
} from './security.ts';
import { inTransaction } from './db.ts';
import { consumeRecoveryKey, issueRecoveryKeys } from './recovery.ts';
import { verifyKeyBundle, type PublicKeyBundle } from '@relayview/shared/crypto';
import { isUuid } from '@relayview/shared/util';
import type { ServerConfig } from './config.ts';

function validBundleShape(b: unknown): b is PublicKeyBundle {
  if (typeof b !== 'object' || b === null) return false;
  const o = b as Record<string, unknown>;
  return (
    isUuid(o['accountId']) &&
    typeof o['ecdhPub'] === 'object' &&
    typeof o['ecdsaPub'] === 'object' &&
    typeof o['bindingSig'] === 'string'
  );
}

async function fetchSessionUser(pool: pg.Pool, userId: string): Promise<SessionUser | null> {
  const { rows } = await pool.query<{
    id: string;
    username: string;
    created_at: Date;
    stealth_mode: boolean;
    read_receipts_enabled: boolean;
    auto_blur_images: boolean;
    recovery_remaining: string;
  }>(
    `SELECT u.id, u.username, u.created_at, u.stealth_mode, u.read_receipts_enabled, u.auto_blur_images,
            (SELECT count(*) FROM recovery_keys rk WHERE rk.user_id = u.id AND rk.used_at IS NULL) AS recovery_remaining
     FROM users u WHERE u.id = $1`,
    [userId],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    createdAt: row.created_at.toISOString(),
    stealthMode: row.stealth_mode,
    readReceiptsEnabled: row.read_receipts_enabled,
    autoBlurImages: row.auto_blur_images,
    recoveryKeysRemaining: Number(row.recovery_remaining),
  };
}

export function accountRoutes(pool: pg.Pool, config: ServerConfig, publishPresence: (userId: string) => Promise<void>): Router {
  const r = Router();
  const authLimiter = rateLimit(config.rateLimitAuthPerMinute, 60_000);

  r.post('/api/signup', authLimiter, async (req: AuthedRequest, res: Response) => {
    const { userId, username, password, keyBundle } = req.body ?? {};
    if (!isUuid(userId) || !isNonEmptyString(username) || !isNonEmptyString(password, 512)) {
      res.status(400).json({ error: 'invalid_input' });
      return;
    }
    const uname = username.toLowerCase();
    if (!USERNAME_RE.test(uname)) {
      res.status(400).json({ error: 'invalid_username' });
      return;
    }
    if (password.length < 8) {
      res.status(400).json({ error: 'password_too_short' });
      return;
    }
    if (!validBundleShape(keyBundle) || keyBundle.accountId !== userId) {
      res.status(400).json({ error: 'invalid_key_bundle' });
      return;
    }
    if (!(await verifyKeyBundle(keyBundle))) {
      res.status(400).json({ error: 'invalid_key_bundle_signature' });
      return;
    }

    const passwordHash = await hashPassword(password);
    let recoveryKeys: string[] = [];
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('INSERT INTO users (id, username, password_hash) VALUES ($1, $2, $3)', [
        userId,
        uname,
        passwordHash,
      ]);
      await client.query('INSERT INTO key_bundles (account_id, bundle) VALUES ($1, $2)', [
        userId,
        JSON.stringify(keyBundle),
      ]);
      recoveryKeys = await issueRecoveryKeys(client, userId);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      if ((err as { code?: string }).code === '23505') {
        res.status(409).json({ error: 'username_taken' });
        return;
      }
      throw err;
    } finally {
      client.release();
    }

    const session = await createSession(pool, userId, config.sessionTtlDays, req.headers['user-agent']);
    res.setHeader(
      'Set-Cookie',
      sessionCookieValue(session.token, config.sessionTtlDays * 24 * 3600, config.isProduction),
    );
    auditLog('signup', { userId });
    res.json({
      user: {
        id: userId,
        username: uname,
        createdAt: new Date().toISOString(),
        stealthMode: false,
        readReceiptsEnabled: true,
        autoBlurImages: true,
        recoveryKeysRemaining: recoveryKeys.length,
      } satisfies SessionUser,
      recoveryKeys,
    });
  });

  r.post('/api/login', authLimiter, async (req: AuthedRequest, res: Response) => {
    const { username, password } = req.body ?? {};
    if (!isNonEmptyString(username) || !isNonEmptyString(password, 512)) {
      res.status(400).json({ error: 'invalid_input' });
      return;
    }
    const { rows } = await pool.query<{ id: string; password_hash: string }>(
      'SELECT id, password_hash FROM users WHERE username = $1',
      [username.toLowerCase()],
    );
    const user = rows[0];
    // run verification even when the user doesn't exist to reduce timing signal
    const ok = user
      ? await verifyPassword(user.password_hash, password)
      : (await hashPassword(password).catch(() => ''), false);
    if (!user || !ok) {
      res.status(401).json({ error: 'invalid_credentials' });
      return;
    }
    const session = await createSession(pool, user.id, config.sessionTtlDays, req.headers['user-agent']);
    res.setHeader(
      'Set-Cookie',
      sessionCookieValue(session.token, config.sessionTtlDays * 24 * 3600, config.isProduction),
    );
    const sessionUser = (await fetchSessionUser(pool, user.id))!;
    auditLog('login', { userId: user.id });
    res.json({ user: sessionUser });
  });

  /**
   * Recover account with a Security / Recovery Key (no email reset).
   * Verifies username + unused recovery key, sets new password, marks key used,
   * invalidates all prior sessions, and signs the user in.
   */
  r.post('/api/recover', authLimiter, async (req: AuthedRequest, res: Response) => {
    const { username, recoveryKey, newPassword } = req.body ?? {};
    if (
      !isNonEmptyString(username, 64) ||
      !isNonEmptyString(recoveryKey, 128) ||
      !isNonEmptyString(newPassword, 512)
    ) {
      res.status(400).json({ error: 'invalid_input' });
      return;
    }
    if (newPassword.length < 8) {
      res.status(400).json({ error: 'password_too_short' });
      return;
    }

    const { rows } = await pool.query<{ id: string }>(
      'SELECT id FROM users WHERE username = $1',
      [username.trim().toLowerCase()],
    );
    const user = rows[0];
    if (!user) {
      res.status(401).json({ error: 'invalid_recovery_key' });
      return;
    }

    const consumed = await inTransaction(pool, async (client) => {
      const result = await consumeRecoveryKey(client, user.id, recoveryKey);
      if (!result.ok) return null;
      const passwordHash = await hashPassword(newPassword);
      await client.query('UPDATE users SET password_hash = $1 WHERE id = $2', [passwordHash, user.id]);
      await client.query('DELETE FROM sessions WHERE user_id = $1', [user.id]);
      return result;
    });

    if (!consumed) {
      res.status(401).json({ error: 'invalid_recovery_key' });
      return;
    }

    const session = await createSession(pool, user.id, config.sessionTtlDays, req.headers['user-agent']);
    res.setHeader(
      'Set-Cookie',
      sessionCookieValue(session.token, config.sessionTtlDays * 24 * 3600, config.isProduction),
    );
    const sessionUser = (await fetchSessionUser(pool, user.id))!;
    auditLog('account_recovered', { userId: user.id, remainingKeys: consumed.remaining });
    res.json({ user: sessionUser, remainingKeys: consumed.remaining });
  });

  /** Regenerate all recovery keys while signed in (requires current password). */
  r.post('/api/me/recovery-keys/regenerate', requireAuth, authLimiter, async (req: AuthedRequest, res: Response) => {
    const { password } = req.body ?? {};
    if (!isNonEmptyString(password, 512)) {
      res.status(400).json({ error: 'invalid_input' });
      return;
    }
    const { rows } = await pool.query<{ password_hash: string }>(
      'SELECT password_hash FROM users WHERE id = $1',
      [req.user!.id],
    );
    if (!rows[0] || !(await verifyPassword(rows[0].password_hash, password))) {
      res.status(403).json({ error: 'wrong_password' });
      return;
    }
    const recoveryKeys = await inTransaction(pool, (client) => issueRecoveryKeys(client, req.user!.id));
    auditLog('recovery_keys_regenerated', { userId: req.user!.id });
    res.json({ recoveryKeys, remainingKeys: recoveryKeys.length });
  });

  r.post('/api/logout', async (req: AuthedRequest, res: Response) => {
    if (req.sessionToken) await destroySession(pool, req.sessionToken).catch(() => {});
    res.setHeader('Set-Cookie', clearSessionCookieValue());
    res.json({ ok: true });
  });

  r.get('/api/me', (req: AuthedRequest, res: Response) => {
    if (!req.user) {
      res.status(401).json({ error: 'unauthenticated' });
      return;
    }
    res.json({ user: req.user });
  });

  r.patch('/api/me/presence', requireAuth, async (req: AuthedRequest, res: Response) => {
    const { stealthMode } = req.body ?? {};
    if (typeof stealthMode !== 'boolean') {
      res.status(400).json({ error: 'invalid_input' });
      return;
    }
    const userId = req.user!.id;
    await pool.query('UPDATE users SET stealth_mode = $1 WHERE id = $2', [stealthMode, userId]);
    await publishPresence(userId);
    res.json({ stealthMode });
  });

  /** Privacy settings: stealthMode, readReceiptsEnabled, autoBlurImages. */
  r.patch('/api/me/privacy', requireAuth, async (req: AuthedRequest, res: Response) => {
    const { stealthMode, readReceiptsEnabled, autoBlurImages } = req.body ?? {};
    const updates: string[] = [];
    const values: unknown[] = [];
    let stealthChanged = false;

    if (typeof stealthMode === 'boolean') {
      values.push(stealthMode);
      updates.push(`stealth_mode = $${values.length}`);
      stealthChanged = true;
    }
    if (typeof readReceiptsEnabled === 'boolean') {
      values.push(readReceiptsEnabled);
      updates.push(`read_receipts_enabled = $${values.length}`);
    }
    if (typeof autoBlurImages === 'boolean') {
      values.push(autoBlurImages);
      updates.push(`auto_blur_images = $${values.length}`);
    }
    if (updates.length === 0) {
      res.status(400).json({ error: 'invalid_input' });
      return;
    }
    values.push(req.user!.id);
    await pool.query(`UPDATE users SET ${updates.join(', ')} WHERE id = $${values.length}`, values);
    if (stealthChanged) await publishPresence(req.user!.id);
    const user = (await fetchSessionUser(pool, req.user!.id))!;
    res.json({ user });
  });

  /** Blocked contacts management. */
  r.get('/api/me/blocked', requireAuth, async (req: AuthedRequest, res: Response) => {
    const { rows } = await pool.query<{ user_id: string; username: string; created_at: Date }>(
      `SELECT u.id AS user_id, u.username, b.created_at
       FROM blocked_users b
       JOIN users u ON u.id = b.blocked_id
       WHERE b.blocker_id = $1
       ORDER BY b.created_at DESC`,
      [req.user!.id],
    );
    const blocked: BlockedUser[] = rows.map((row) => ({
      userId: row.user_id,
      username: row.username,
      blockedAt: row.created_at.toISOString(),
    }));
    res.json({ blocked });
  });

  r.post('/api/me/blocked', requireAuth, async (req: AuthedRequest, res: Response) => {
    const { userId, username } = req.body ?? {};
    let targetId: string | null = null;
    let targetUsername = '';

    if (isUuid(userId)) {
      const { rows } = await pool.query<{ id: string; username: string }>(
        'SELECT id, username FROM users WHERE id = $1',
        [userId],
      );
      if (rows[0]) {
        targetId = rows[0].id;
        targetUsername = rows[0].username;
      }
    } else if (isNonEmptyString(username, 64)) {
      const { rows } = await pool.query<{ id: string; username: string }>(
        'SELECT id, username FROM users WHERE username = $1',
        [username.trim().toLowerCase()],
      );
      if (rows[0]) {
        targetId = rows[0].id;
        targetUsername = rows[0].username;
      }
    } else {
      res.status(400).json({ error: 'invalid_input' });
      return;
    }

    if (!targetId) {
      res.status(404).json({ error: 'user_not_found' });
      return;
    }
    if (targetId === req.user!.id) {
      res.status(400).json({ error: 'cannot_block_self' });
      return;
    }

    await pool.query(
      'INSERT INTO blocked_users (blocker_id, blocked_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
      [req.user!.id, targetId],
    );
    auditLog('user_blocked', { blockerId: req.user!.id, blockedId: targetId });
    res.status(201).json({
      blocked: {
        userId: targetId,
        username: targetUsername,
        blockedAt: new Date().toISOString(),
      } satisfies BlockedUser,
    });
  });

  r.delete('/api/me/blocked/:userId', requireAuth, async (req: AuthedRequest, res: Response) => {
    const targetId = req.params['userId'] ?? '';
    if (!isUuid(targetId)) {
      res.status(400).json({ error: 'invalid_input' });
      return;
    }
    await pool.query('DELETE FROM blocked_users WHERE blocker_id = $1 AND blocked_id = $2', [
      req.user!.id,
      targetId,
    ]);
    auditLog('user_unblocked', { blockerId: req.user!.id, blockedId: targetId });
    res.json({ ok: true });
  });

  /** Device / Session Management. */
  r.get('/api/me/sessions', requireAuth, async (req: AuthedRequest, res: Response) => {
    const { rows } = await pool.query<{
      id: string;
      user_agent: string;
      device_label: string;
      created_at: Date;
      last_active_at: Date;
      expires_at: Date;
    }>(
      `SELECT id, user_agent, device_label, created_at, last_active_at, expires_at
       FROM sessions
       WHERE user_id = $1 AND expires_at > now()
       ORDER BY last_active_at DESC`,
      [req.user!.id],
    );
    const sessions: DeviceSession[] = rows.map((row) => ({
      id: row.id,
      userAgent: row.user_agent,
      deviceLabel: row.device_label,
      createdAt: row.created_at.toISOString(),
      lastActiveAt: row.last_active_at.toISOString(),
      expiresAt: row.expires_at.toISOString(),
      current: row.id === req.sessionId,
    }));
    res.json({ sessions });
  });

  r.delete('/api/me/sessions/:sessionId', requireAuth, async (req: AuthedRequest, res: Response) => {
    const sessionId = req.params['sessionId'] ?? '';
    if (!isUuid(sessionId)) {
      res.status(400).json({ error: 'invalid_input' });
      return;
    }
    const { rowCount } = await pool.query(
      'DELETE FROM sessions WHERE id = $1 AND user_id = $2',
      [sessionId, req.user!.id],
    );
    if (!rowCount) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    if (sessionId === req.sessionId) {
      res.setHeader('Set-Cookie', clearSessionCookieValue());
    }
    auditLog('session_revoked', { userId: req.user!.id });
    res.json({ ok: true });
  });

  r.post('/api/me/sessions/revoke-others', requireAuth, async (req: AuthedRequest, res: Response) => {
    if (!req.sessionToken) {
      res.status(401).json({ error: 'unauthenticated' });
      return;
    }
    const { rowCount } = await pool.query(
      'DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2',
      [req.user!.id, sha256(req.sessionToken)],
    );
    auditLog('other_sessions_revoked', { userId: req.user!.id, revoked: rowCount ?? 0 });
    res.json({ ok: true, revoked: rowCount ?? 0 });
  });

  r.patch('/api/me/username', requireAuth, authLimiter, async (req: AuthedRequest, res: Response) => {
    const { username } = req.body ?? {};
    if (!isNonEmptyString(username, 64)) {
      res.status(400).json({ error: 'invalid_input' });
      return;
    }
    const uname = username.toLowerCase();
    if (!USERNAME_RE.test(uname)) {
      res.status(400).json({ error: 'invalid_username' });
      return;
    }
    if (uname === req.user!.username) {
      res.json({ user: req.user });
      return;
    }
    try {
      const { rowCount } = await pool.query('UPDATE users SET username = $1 WHERE id = $2', [uname, req.user!.id]);
      if (!rowCount) {
        res.status(404).json({ error: 'not_found' });
        return;
      }
      const updated = (await fetchSessionUser(pool, req.user!.id))!;
      auditLog('username_changed', { userId: req.user!.id });
      res.json({ user: updated });
    } catch (err) {
      if ((err as { code?: string }).code === '23505') {
        res.status(409).json({ error: 'username_taken' });
        return;
      }
      throw err;
    }
  });

  r.post('/api/me/password', requireAuth, authLimiter, async (req: AuthedRequest, res: Response) => {
    const { currentPassword, newPassword } = req.body ?? {};
    if (!isNonEmptyString(currentPassword, 512) || !isNonEmptyString(newPassword, 512)) {
      res.status(400).json({ error: 'invalid_input' });
      return;
    }
    if (newPassword.length < 8) {
      res.status(400).json({ error: 'password_too_short' });
      return;
    }
    const { rows } = await pool.query<{ password_hash: string }>(
      'SELECT password_hash FROM users WHERE id = $1',
      [req.user!.id],
    );
    if (!rows[0] || !(await verifyPassword(rows[0].password_hash, currentPassword))) {
      res.status(403).json({ error: 'wrong_password' });
      return;
    }
    const passwordHash = await hashPassword(newPassword);
    await pool.query('UPDATE users SET password_hash = $1 WHERE id = $2', [passwordHash, req.user!.id]);
    if (req.sessionToken) {
      await pool.query(
        'DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2',
        [req.user!.id, sha256(req.sessionToken)],
      );
    }
    auditLog('password_changed', { userId: req.user!.id });
    res.json({ ok: true });
  });

  r.delete('/api/me', requireAuth, authLimiter, async (req: AuthedRequest, res: Response) => {
    const { password } = req.body ?? {};
    if (!isNonEmptyString(password, 512)) {
      res.status(400).json({ error: 'invalid_input' });
      return;
    }
    const { rows } = await pool.query<{ password_hash: string }>(
      'SELECT password_hash FROM users WHERE id = $1',
      [req.user!.id],
    );
    if (!rows[0] || !(await verifyPassword(rows[0].password_hash, password))) {
      res.status(403).json({ error: 'wrong_password' });
      return;
    }
    const userId = req.user!.id;
    await inTransaction(pool, async (client) => {
      await client.query('DELETE FROM message_status WHERE sender_id = $1 OR recipient_id = $1', [userId]);
      await client.query('DELETE FROM queue_messages WHERE sender_id = $1 OR recipient_id = $1', [userId]);
      await client.query('UPDATE invites SET used_by = NULL WHERE used_by = $1', [userId]);
      await client.query('DELETE FROM users WHERE id = $1', [userId]);
    });
    res.setHeader('Set-Cookie', clearSessionCookieValue());
    auditLog('account_deleted', { userId });
    res.json({ ok: true });
  });

  r.post('/api/keys', requireAuth, async (req: AuthedRequest, res: Response) => {
    const { keyBundle } = req.body ?? {};
    if (!validBundleShape(keyBundle) || keyBundle.accountId !== req.user!.id) {
      res.status(400).json({ error: 'invalid_key_bundle' });
      return;
    }
    if (!(await verifyKeyBundle(keyBundle))) {
      res.status(400).json({ error: 'invalid_key_bundle_signature' });
      return;
    }
    await pool.query(
      `INSERT INTO key_bundles (account_id, bundle) VALUES ($1, $2)
       ON CONFLICT (account_id) DO UPDATE SET bundle = EXCLUDED.bundle, updated_at = now()`,
      [req.user!.id, JSON.stringify(keyBundle)],
    );
    auditLog('keybundle_replaced', { userId: req.user!.id });
    res.json({ ok: true });
  });

  return r;
}
