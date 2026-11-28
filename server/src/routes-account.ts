/**
 * Account routes: signup, login, logout, session probe, key bundle management.
 */

import { Router, type Response } from 'express';
import type pg from 'pg';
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

    const session = await createSession(pool, userId, config.sessionTtlDays);
    res.setHeader(
      'Set-Cookie',
      sessionCookieValue(session.token, config.sessionTtlDays * 24 * 3600, config.isProduction),
    );
    auditLog('signup', { userId });
    res.json({ user: { id: userId, username: uname, createdAt: new Date().toISOString(), stealthMode: false } });
  });

  r.post('/api/login', authLimiter, async (req: AuthedRequest, res: Response) => {
    const { username, password } = req.body ?? {};
    if (!isNonEmptyString(username) || !isNonEmptyString(password, 512)) {
      res.status(400).json({ error: 'invalid_input' });
      return;
    }
    const { rows } = await pool.query<{ id: string; username: string; password_hash: string; created_at: Date; stealth_mode: boolean }>(
      'SELECT id, username, password_hash, created_at, stealth_mode FROM users WHERE username = $1',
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
    const session = await createSession(pool, user.id, config.sessionTtlDays);
    res.setHeader(
      'Set-Cookie',
      sessionCookieValue(session.token, config.sessionTtlDays * 24 * 3600, config.isProduction),
    );
    auditLog('login', { userId: user.id });
    res.json({ user: { id: user.id, username: user.username, createdAt: user.created_at.toISOString(), stealthMode: user.stealth_mode } });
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

  /** Change the account username. Exact-match contact lookup and chat
   *  summaries read the users table, so the new name propagates everywhere
   *  on the next refresh; key bundles are unaffected (they bind the id). */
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
      const { rows } = await pool.query<{ id: string; username: string; created_at: Date; stealth_mode: boolean }>(
        'UPDATE users SET username = $1 WHERE id = $2 RETURNING id, username, created_at, stealth_mode',
        [uname, req.user!.id],
      );
      const row = rows[0];
      if (!row) {
        res.status(404).json({ error: 'not_found' });
        return;
      }
      auditLog('username_changed', { userId: req.user!.id });
      res.json({ user: { id: row.id, username: row.username, createdAt: row.created_at.toISOString(), stealthMode: row.stealth_mode } });
    } catch (err) {
      if ((err as { code?: string }).code === '23505') {
        res.status(409).json({ error: 'username_taken' });
        return;
      }
      throw err;
    }
  });

  /** Change the account password. Verifies the current one, then invalidates
   *  every OTHER session — a hijacked session cannot survive a password change. */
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

  /**
   * Permanently delete the account. Requires password confirmation. Removes
   * everything tied to the account: the user row cascades sessions, key
   * bundle, chats (and their queued ciphertexts) and own invites; queued
   * copies and terminal status records involving the account are purged
   * explicitly; invites the account accepted keep no reference to it.
   */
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

  /** Replace the account key bundle (e.g. after loss of browser keys).
   *  Contacts who pinned the old bundle will detect the change locally. */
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
