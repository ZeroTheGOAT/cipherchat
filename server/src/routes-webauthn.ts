/**
 * WebAuthn / Platform Authenticator (Biometric Login) routes.
 * Uses Node's built-in node:crypto for challenge/signature verification.
 */

import { Router, type Response } from 'express';
import { createHash, createPublicKey, verify as cryptoVerify } from 'node:crypto';
import type pg from 'pg';
import type { WebAuthnCredentialInfo } from '@relayview/shared/types';
import { isUuid, newUuid } from '@relayview/shared/util';
import { createSession, requireAuth, type AuthedRequest } from './auth.ts';
import type { ServerConfig } from './config.ts';
import {
  auditLog,
  isNonEmptyString,
  randomToken,
  rateLimit,
  sessionCookieValue,
} from './security.ts';

function getRpId(req: AuthedRequest): string {
  const host = (req.headers['x-forwarded-host'] as string | undefined) ?? req.headers.host ?? 'localhost';
  return host.split(',')[0]!.trim().replace(/:\d+$/, '');
}

function getExpectedOrigin(req: AuthedRequest): string {
  const origin = req.headers.origin;
  if (typeof origin === 'string' && origin.length > 0) return origin;
  const proto = (req.headers['x-forwarded-proto'] as string | undefined)?.split(',')[0]?.trim() ?? 'http';
  const host = (req.headers['x-forwarded-host'] as string | undefined)?.split(',')[0]?.trim() ?? req.headers.host ?? 'localhost';
  return `${proto}://${host}`;
}

function fromBase64Url(b64url: string): Buffer {
  const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  return Buffer.from(padded, 'base64');
}

function parseAuthData(authData: Buffer): { rpIdHash: Buffer; flags: number; signCount: number } | null {
  if (authData.length < 37) return null;
  return {
    rpIdHash: authData.subarray(0, 32),
    flags: authData[32]!,
    signCount: authData.readUInt32BE(33),
  };
}

export function webauthnRoutes(pool: pg.Pool, config: ServerConfig): Router {
  const r = Router();
  const authLimiter = rateLimit(config.rateLimitAuthPerMinute, 60_000);

  /** List enrolled biometric credentials for the current user. */
  r.get('/api/webauthn/credentials', requireAuth, async (req: AuthedRequest, res: Response) => {
    const { rows } = await pool.query<{
      id: string;
      credential_id: string;
      label: string;
      created_at: Date;
      last_used_at: Date | null;
    }>(
      `SELECT id, credential_id, label, created_at, last_used_at
       FROM webauthn_credentials
       WHERE user_id = $1
       ORDER BY created_at DESC`,
      [req.user!.id],
    );
    const credentials: WebAuthnCredentialInfo[] = rows.map((row) => ({
      id: row.id,
      credentialId: row.credential_id,
      label: row.label,
      createdAt: row.created_at.toISOString(),
      lastUsedAt: row.last_used_at ? row.last_used_at.toISOString() : null,
    }));
    res.json({ credentials });
  });

  /** Remove an enrolled biometric credential. */
  r.delete('/api/webauthn/credentials/:id', requireAuth, async (req: AuthedRequest, res: Response) => {
    const id = req.params['id'] ?? '';
    if (!isUuid(id)) {
      res.status(400).json({ error: 'invalid_input' });
      return;
    }
    const { rowCount } = await pool.query(
      'DELETE FROM webauthn_credentials WHERE id = $1 AND user_id = $2',
      [id, req.user!.id],
    );
    if (!rowCount) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    auditLog('webauthn_removed', { userId: req.user!.id });
    res.json({ ok: true });
  });

  /** Begin biometric enrollment (registration). */
  r.post('/api/webauthn/register/options', requireAuth, async (req: AuthedRequest, res: Response) => {
    const challenge = randomToken(32);
    const expiresAt = new Date(Date.now() + 5 * 60_000);
    await pool.query('DELETE FROM webauthn_challenges WHERE expires_at < now()');
    await pool.query(
      'INSERT INTO webauthn_challenges (challenge, user_id, kind, expires_at) VALUES ($1, $2, $3, $4)',
      [challenge, req.user!.id, 'register', expiresAt],
    );

    const { rows: existing } = await pool.query<{ credential_id: string }>(
      'SELECT credential_id FROM webauthn_credentials WHERE user_id = $1',
      [req.user!.id],
    );

    res.json({
      challenge,
      rp: { name: 'CipherChat', id: getRpId(req) },
      user: {
        id: Buffer.from(req.user!.id, 'utf8').toString('base64url'),
        name: req.user!.username,
        displayName: req.user!.username,
      },
      pubKeyCredParams: [
        { type: 'public-key', alg: -7 },   // ES256
        { type: 'public-key', alg: -257 }, // RS256
      ],
      authenticatorSelection: {
        authenticatorAttachment: 'platform',
        userVerification: 'required',
        residentKey: 'preferred',
      },
      timeout: 60_000,
      excludeCredentials: existing.map((c) => ({ type: 'public-key', id: c.credential_id })),
    });
  });

  /** Complete biometric enrollment. */
  r.post('/api/webauthn/register/verify', requireAuth, async (req: AuthedRequest, res: Response) => {
    const { credentialId, clientDataJSON, authenticatorData, publicKeySpki, transports, label } = req.body ?? {};
    if (
      !isNonEmptyString(credentialId, 512) ||
      !isNonEmptyString(clientDataJSON, 4096) ||
      !isNonEmptyString(authenticatorData, 4096) ||
      !isNonEmptyString(publicKeySpki, 4096)
    ) {
      res.status(400).json({ error: 'invalid_input' });
      return;
    }

    let clientData: { type?: string; challenge?: string; origin?: string };
    try {
      clientData = JSON.parse(fromBase64Url(clientDataJSON).toString('utf8')) as typeof clientData;
    } catch {
      res.status(400).json({ error: 'invalid_client_data' });
      return;
    }

    if (clientData.type !== 'webauthn.create' || !isNonEmptyString(clientData.challenge, 256)) {
      res.status(400).json({ error: 'invalid_client_data' });
      return;
    }

    const expectedOrigin = getExpectedOrigin(req);
    if (clientData.origin !== expectedOrigin) {
      res.status(400).json({ error: 'origin_mismatch' });
      return;
    }

    const { rows: challengeRows } = await pool.query<{ challenge: string }>(
      `DELETE FROM webauthn_challenges
       WHERE challenge = $1 AND user_id = $2 AND kind = 'register' AND expires_at > now()
       RETURNING challenge`,
      [clientData.challenge, req.user!.id],
    );
    if (!challengeRows[0]) {
      res.status(400).json({ error: 'challenge_expired' });
      return;
    }

    const authDataBuf = fromBase64Url(authenticatorData);
    const parsed = parseAuthData(authDataBuf);
    if (!parsed) {
      res.status(400).json({ error: 'invalid_authenticator_data' });
      return;
    }
    const expectedRpHash = createHash('sha256').update(getRpId(req)).digest();
    if (!parsed.rpIdHash.equals(expectedRpHash)) {
      res.status(400).json({ error: 'rp_id_mismatch' });
      return;
    }
    // User Present bit (0x01) must be set
    if ((parsed.flags & 0x01) === 0) {
      res.status(400).json({ error: 'user_not_present' });
      return;
    }

    // Validate SPKI public key parses cleanly
    try {
      createPublicKey({ key: fromBase64Url(publicKeySpki), format: 'der', type: 'spki' });
    } catch {
      res.status(400).json({ error: 'invalid_public_key' });
      return;
    }

    const cleanLabel = isNonEmptyString(label, 80) ? label.trim() : 'Biometric Device';
    const cleanTransports = Array.isArray(transports)
      ? transports.filter((t): t is string => typeof t === 'string').slice(0, 6)
      : [];

    const id = newUuid();
    try {
      await pool.query(
        `INSERT INTO webauthn_credentials (id, user_id, credential_id, public_key, sign_count, transports, label)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [id, req.user!.id, credentialId, publicKeySpki, parsed.signCount, cleanTransports, cleanLabel],
      );
    } catch (err) {
      if ((err as { code?: string }).code === '23505') {
        res.status(409).json({ error: 'credential_already_registered' });
        return;
      }
      throw err;
    }

    auditLog('webauthn_registered', { userId: req.user!.id });
    res.status(201).json({
      credential: {
        id,
        credentialId,
        label: cleanLabel,
        createdAt: new Date().toISOString(),
        lastUsedAt: null,
      } satisfies WebAuthnCredentialInfo,
    });
  });

  /** Begin biometric login (assertion). */
  r.post('/api/webauthn/login/options', authLimiter, async (req: AuthedRequest, res: Response) => {
    const { username } = req.body ?? {};
    if (!isNonEmptyString(username, 64)) {
      res.status(400).json({ error: 'invalid_input' });
      return;
    }
    const { rows: users } = await pool.query<{ id: string }>(
      'SELECT id FROM users WHERE username = $1',
      [username.trim().toLowerCase()],
    );
    const user = users[0];
    if (!user) {
      res.status(404).json({ error: 'no_biometrics_enrolled' });
      return;
    }
    const { rows: creds } = await pool.query<{ credential_id: string; transports: string[] }>(
      'SELECT credential_id, transports FROM webauthn_credentials WHERE user_id = $1',
      [user.id],
    );
    if (creds.length === 0) {
      res.status(404).json({ error: 'no_biometrics_enrolled' });
      return;
    }

    const challenge = randomToken(32);
    const expiresAt = new Date(Date.now() + 5 * 60_000);
    await pool.query('DELETE FROM webauthn_challenges WHERE expires_at < now()');
    await pool.query(
      'INSERT INTO webauthn_challenges (challenge, user_id, kind, expires_at) VALUES ($1, $2, $3, $4)',
      [challenge, user.id, 'authenticate', expiresAt],
    );

    res.json({
      challenge,
      rpId: getRpId(req),
      timeout: 60_000,
      userVerification: 'required',
      allowCredentials: creds.map((c) => ({
        type: 'public-key',
        id: c.credential_id,
        ...(c.transports.length > 0 ? { transports: c.transports } : {}),
      })),
    });
  });

  /** Complete biometric login (verify assertion signature & issue session). */
  r.post('/api/webauthn/login/verify', authLimiter, async (req: AuthedRequest, res: Response) => {
    const { credentialId, clientDataJSON, authenticatorData, signature } = req.body ?? {};
    if (
      !isNonEmptyString(credentialId, 512) ||
      !isNonEmptyString(clientDataJSON, 4096) ||
      !isNonEmptyString(authenticatorData, 4096) ||
      !isNonEmptyString(signature, 4096)
    ) {
      res.status(400).json({ error: 'invalid_input' });
      return;
    }

    const clientDataBuf = fromBase64Url(clientDataJSON);
    let clientData: { type?: string; challenge?: string; origin?: string };
    try {
      clientData = JSON.parse(clientDataBuf.toString('utf8')) as typeof clientData;
    } catch {
      res.status(400).json({ error: 'invalid_client_data' });
      return;
    }

    if (clientData.type !== 'webauthn.get' || !isNonEmptyString(clientData.challenge, 256)) {
      res.status(400).json({ error: 'invalid_client_data' });
      return;
    }
    if (clientData.origin !== getExpectedOrigin(req)) {
      res.status(400).json({ error: 'origin_mismatch' });
      return;
    }

    const { rows: credRows } = await pool.query<{
      id: string;
      user_id: string;
      public_key: string;
      sign_count: string;
    }>(
      'SELECT id, user_id, public_key, sign_count FROM webauthn_credentials WHERE credential_id = $1',
      [credentialId],
    );
    const cred = credRows[0];
    if (!cred) {
      res.status(401).json({ error: 'invalid_credentials' });
      return;
    }

    const { rows: challengeRows } = await pool.query<{ challenge: string }>(
      `DELETE FROM webauthn_challenges
       WHERE challenge = $1 AND user_id = $2 AND kind = 'authenticate' AND expires_at > now()
       RETURNING challenge`,
      [clientData.challenge, cred.user_id],
    );
    if (!challengeRows[0]) {
      res.status(400).json({ error: 'challenge_expired' });
      return;
    }

    const authDataBuf = fromBase64Url(authenticatorData);
    const parsed = parseAuthData(authDataBuf);
    if (!parsed) {
      res.status(400).json({ error: 'invalid_authenticator_data' });
      return;
    }
    const expectedRpHash = createHash('sha256').update(getRpId(req)).digest();
    if (!parsed.rpIdHash.equals(expectedRpHash)) {
      res.status(400).json({ error: 'rp_id_mismatch' });
      return;
    }
    if ((parsed.flags & 0x01) === 0) {
      res.status(400).json({ error: 'user_not_present' });
      return;
    }

    const prevCount = Number(cred.sign_count);
    if (parsed.signCount > 0 && prevCount > 0 && parsed.signCount <= prevCount) {
      res.status(401).json({ error: 'sign_count_invalid' });
      return;
    }

    const clientDataHash = createHash('sha256').update(clientDataBuf).digest();
    const signedData = Buffer.concat([authDataBuf, clientDataHash]);
    const pubKey = createPublicKey({
      key: fromBase64Url(cred.public_key),
      format: 'der',
      type: 'spki',
    });
    const sigBuf = fromBase64Url(signature);
    const verified = cryptoVerify('sha256', signedData, pubKey, sigBuf);
    if (!verified) {
      res.status(401).json({ error: 'invalid_signature' });
      return;
    }

    await pool.query(
      'UPDATE webauthn_credentials SET sign_count = $1, last_used_at = now() WHERE id = $2',
      [parsed.signCount, cred.id],
    );

    const { rows: userRows } = await pool.query<{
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
      [cred.user_id],
    );
    const user = userRows[0]!;
    const session = await createSession(pool, user.id, config.sessionTtlDays, req.headers['user-agent']);
    res.setHeader(
      'Set-Cookie',
      sessionCookieValue(session.token, config.sessionTtlDays * 24 * 3600, config.isProduction),
    );
    auditLog('webauthn_login', { userId: user.id });
    res.json({
      user: {
        id: user.id,
        username: user.username,
        createdAt: user.created_at.toISOString(),
        stealthMode: user.stealth_mode,
        readReceiptsEnabled: user.read_receipts_enabled,
        autoBlurImages: user.auto_blur_images,
        recoveryKeysRemaining: Number(user.recovery_remaining),
      },
    });
  });

  return r;
}
