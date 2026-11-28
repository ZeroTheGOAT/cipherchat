/**
 * Authentication: argon2id password hashing, opaque session tokens in
 * httpOnly SameSite=Strict cookies. Only sha256(token) is stored.
 */

import type { Request, Response, NextFunction } from 'express';
import type pg from 'pg';
import argon2 from 'argon2';
import type { SessionUser } from '@relayview/shared/types';
import { parseCookies, randomToken, sha256 } from './security.ts';

export interface AuthedRequest extends Request {
  user?: SessionUser;
  sessionToken?: string;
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
): Promise<{ token: string; expiresAt: Date }> {
  const token = randomToken(32);
  const tokenHash = sha256(token);
  const expiresAt = new Date(Date.now() + ttlDays * 24 * 3600 * 1000);
  await pool.query('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)', [
    tokenHash,
    userId,
    expiresAt,
  ]);
  return { token, expiresAt };
}

export async function destroySession(pool: pg.Pool, token: string): Promise<void> {
  await pool.query('DELETE FROM sessions WHERE token_hash = $1', [sha256(token)]);
}

export async function lookupSession(pool: pg.Pool, token: string): Promise<SessionUser | null> {
  const { rows } = await pool.query<SessionUser>(
    `SELECT u.id, u.username, u.created_at AS "createdAt", u.stealth_mode AS "stealthMode"
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [sha256(token)],
  );
  return rows[0] ?? null;
}

/** Express middleware: attaches req.user when a valid session cookie exists. */
export function sessionMiddleware(pool: pg.Pool) {
  return async (req: AuthedRequest, _res: Response, next: NextFunction) => {
    const token = parseCookies(req.headers.cookie)['rv_session'];
    if (token) {
      const user = await lookupSession(pool, token).catch(() => null);
      if (user) {
        req.user = user;
        req.sessionToken = token;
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
