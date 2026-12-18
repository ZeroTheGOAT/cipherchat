/**
 * Authentication: argon2id password hashing, opaque session tokens in
 * httpOnly SameSite=Strict cookies. Only sha256(token) is stored.
 */

import type { Request, Response, NextFunction } from 'express';
import type pg from 'pg';
import argon2 from 'argon2';
import type { SessionUser } from '@relayview/shared/types';
import { newUuid } from '@relayview/shared/util';
import { parseCookies, randomToken, sha256 } from './security.ts';

export interface AuthedRequest extends Request {
  user?: SessionUser;
  sessionToken?: string;
  sessionId?: string;
}

export function parseDeviceLabel(ua: string | undefined): string {
  if (!ua) return 'Web Browser';
  const browser = /Edg\//i.test(ua)
    ? 'Edge'
    : /Firefox\//i.test(ua)
      ? 'Firefox'
      : /Chrome\//i.test(ua) && !/Edg\//i.test(ua)
        ? 'Chrome'
        : /Safari\//i.test(ua) && !/Chrome\//i.test(ua)
          ? 'Safari'
          : 'Browser';
  const os = /Android/i.test(ua)
    ? 'Android'
    : /iPhone|iPad|iPod/i.test(ua)
      ? 'iOS'
      : /Windows/i.test(ua)
        ? 'Windows'
        : /Mac OS X/i.test(ua)
          ? 'macOS'
          : /Linux/i.test(ua)
            ? 'Linux'
            : '';
  return os ? `${browser} on ${os}` : browser;
}

export async function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, { type: argon2.argon2id });
}

export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, password);
  } catch {
    return false;
  }
}

export async function createSession(
  pool: pg.Pool,
  userId: string,
  ttlDays: number,
  userAgent?: string,
): Promise<{ id: string; token: string; expiresAt: Date }> {
  const id = newUuid();
  const token = randomToken(32);
  const tokenHash = sha256(token);
  const expiresAt = new Date(Date.now() + ttlDays * 24 * 3600 * 1000);
  const ua = (userAgent ?? '').slice(0, 512);
  const label = parseDeviceLabel(ua);
  await pool.query(
    'INSERT INTO sessions (id, token_hash, user_id, expires_at, user_agent, device_label, last_active_at) VALUES ($1, $2, $3, $4, $5, $6, now())',
    [id, tokenHash, userId, expiresAt, ua, label],
  );
  return { id, token, expiresAt };
}

export async function destroySession(pool: pg.Pool, token: string): Promise<void> {
  await pool.query('DELETE FROM sessions WHERE token_hash = $1', [sha256(token)]);
}

export async function lookupSessionWithId(
  pool: pg.Pool,
  token: string,
): Promise<{ user: SessionUser; sessionId: string } | null> {
  const hash = sha256(token);
  const { rows } = await pool.query<{
    id: string;
    username: string;
    createdAt: Date;
    stealthMode: boolean;
    readReceiptsEnabled: boolean;
    autoBlurImages: boolean;
    recoveryKeysRemaining: string;
    sessionId: string;
    lastActiveAt: Date;
  }>(
    `SELECT u.id, u.username, u.created_at AS "createdAt",
            u.stealth_mode AS "stealthMode",
            u.read_receipts_enabled AS "readReceiptsEnabled",
            u.auto_blur_images AS "autoBlurImages",
            (SELECT count(*) FROM recovery_keys rk WHERE rk.user_id = u.id AND rk.used_at IS NULL) AS "recoveryKeysRemaining",
            s.id AS "sessionId",
            s.last_active_at AS "lastActiveAt"
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [hash],
  );
  const row = rows[0];
  if (!row) return null;
  if (Date.now() - row.lastActiveAt.getTime() > 60_000) {
    void pool.query('UPDATE sessions SET last_active_at = now() WHERE token_hash = $1', [hash]).catch(() => {});
  }
  return {
    sessionId: row.sessionId,
    user: {
      id: row.id,
      username: row.username,
      createdAt: row.createdAt.toISOString(),
      stealthMode: row.stealthMode,
      readReceiptsEnabled: row.readReceiptsEnabled,
      autoBlurImages: row.autoBlurImages,
      recoveryKeysRemaining: Number(row.recoveryKeysRemaining),
    },
  };
}

export async function lookupSession(pool: pg.Pool, token: string): Promise<SessionUser | null> {
  const found = await lookupSessionWithId(pool, token);
  return found?.user ?? null;
}

/** Express middleware: attaches req.user when a valid session cookie exists. */
export function sessionMiddleware(pool: pg.Pool) {
  return async (req: AuthedRequest, _res: Response, next: NextFunction) => {
    const token = parseCookies(req.headers.cookie)['rv_session'];
    if (token) {
      const found = await lookupSessionWithId(pool, token).catch(() => null);
      if (found) {
        req.user = found.user;
        req.sessionToken = token;
        req.sessionId = found.sessionId;
      }
    }
    next();
  };
}

/** Guard: reject unauthenticated requests. */
export function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  if (!req.user) {
    res.status(401).json({ error: 'unauthenticated' });
    return;
  }
  next();
}
