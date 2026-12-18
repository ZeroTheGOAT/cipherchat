/**
 * Salted, scrypt-hashed account recovery (security) keys.
 * Plaintext keys are returned ONCE on signup or regeneration and never stored.
 */

import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type pg from 'pg';
import { newUuid } from '@relayview/shared/util';

const scryptAsync = promisify(scrypt);
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const RECOVERY_KEY_COUNT = 8;

/** Normalize user input: uppercase, strip dashes/spaces. */
export function normalizeRecoveryKey(input: string): string {
  return input.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/** Generate one human-readable recovery key like XXXX-XXXX-XXXX-XXXX (80 bits of entropy). */
export function generateRecoveryKey(): string {
  const bytes = randomBytes(16);
  let chars = '';
  for (let i = 0; i < 16; i++) {
    chars += ALPHABET[bytes[i]! % ALPHABET.length];
  }
  return `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}-${chars.slice(12, 16)}`;
}

export async function hashRecoveryKey(key: string): Promise<string> {
  const normalized = normalizeRecoveryKey(key);
  const salt = randomBytes(16);
  const derived = (await scryptAsync(normalized, salt, 32)) as Buffer;
  return `scrypt$${salt.toString('hex')}$${derived.toString('hex')}`;
}

export async function verifyRecoveryKeyHash(stored: string, candidate: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const salt = Buffer.from(parts[1]!, 'hex');
  const expected = Buffer.from(parts[2]!, 'hex');
  const normalized = normalizeRecoveryKey(candidate);
  if (!normalized) return false;
  const derived = (await scryptAsync(normalized, salt, expected.length)) as Buffer;
  if (derived.length !== expected.length) return false;
  return timingSafeEqual(derived, expected);
}

/** Replace all recovery keys for a user and return the new plaintext keys (shown once). */
export async function issueRecoveryKeys(
  client: pg.Pool | pg.PoolClient,
  userId: string,
  count = RECOVERY_KEY_COUNT,
): Promise<string[]> {
  await client.query('DELETE FROM recovery_keys WHERE user_id = $1', [userId]);
  const keys: string[] = [];
  for (let i = 0; i < count; i++) {
    const key = generateRecoveryKey();
    const hash = await hashRecoveryKey(key);
    await client.query(
      'INSERT INTO recovery_keys (id, user_id, key_hash) VALUES ($1, $2, $3)',
      [newUuid(), userId, hash],
    );
    keys.push(key);
  }
  return keys;
}

/**
 * Verify and consume one unused recovery key for a user.
 * Returns { ok: true, remaining } if valid, or { ok: false }.
 */
export async function consumeRecoveryKey(
  client: pg.Pool | pg.PoolClient,
  userId: string,
  candidate: string,
): Promise<{ ok: true; remaining: number } | { ok: false }> {
  const { rows } = await client.query<{ id: string; key_hash: string }>(
    'SELECT id, key_hash FROM recovery_keys WHERE user_id = $1 AND used_at IS NULL',
    [userId],
  );
  let matchedId: string | null = null;
  for (const row of rows) {
    if (await verifyRecoveryKeyHash(row.key_hash, candidate)) {
      matchedId = row.id;
      break;
    }
  }
  if (!matchedId) return { ok: false };
  await client.query('UPDATE recovery_keys SET used_at = now() WHERE id = $1', [matchedId]);
  return { ok: true, remaining: rows.length - 1 };
}

export async function isBlockedEitherWay(
  pool: pg.Pool,
  userA: string,
  userB: string,
): Promise<boolean> {
  const { rows } = await pool.query<{ exists: boolean }>(
    `SELECT EXISTS(
       SELECT 1 FROM blocked_users
       WHERE (blocker_id = $1 AND blocked_id = $2)
          OR (blocker_id = $2 AND blocked_id = $1)
     ) AS exists`,
    [userA, userB],
  );
  return !!rows[0]?.exists;
}
