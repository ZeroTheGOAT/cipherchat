/**
 * Client-side crypto engine: direction key derivation with caching,
 * fingerprints, verification state resolution, and the encrypt/decrypt
 * pipeline wrappers. Uses only the shared, audited crypto package.
 */

import {
  accountFingerprint,
  buildKeyBundle,
  deriveDirectionKey,
  encryptMessage,
  decryptMessage,
  generateAccountKeys,
  importEcdhPublicKey,
  safetyCode,
  verifyKeyBundle,
  type AccountKeyPair,
  type PublicKeyBundle,
} from '@relayview/shared/crypto';
import { makeEnvelope, validateEnvelope, type Envelope } from '@relayview/shared/envelope';
import { bytesToHex, newUuid } from '@relayview/shared/util';
import type { VerificationState } from './db.ts';

/* ------------------------------------------------------------------ */
/* key caching: direction keys are expensive to derive per message     */
/* ------------------------------------------------------------------ */

const dirKeyCache = new Map<string, Promise<CryptoKey>>();

function cacheKey(chatId: string, senderId: string, recipientId: string, peerFp: string): string {
  return `${chatId}:${senderId}:${recipientId}:${peerFp}`;
}

/**
 * Derive (and cache) the direction key. The fingerprint in the cache key
 * means a changed peer bundle never reuses an old key silently.
 */
export async function getDirectionKey(
  ownKeys: AccountKeyPair,
  peerBundle: PublicKeyBundle,
  chatId: string,
  senderId: string,
  recipientId: string,
  peerFingerprintHex: string,
): Promise<CryptoKey> {
  const key = cacheKey(chatId, senderId, recipientId, peerFingerprintHex);
  let cached = dirKeyCache.get(key);
  if (!cached) {
    cached = (async () => {
      const peerPub = await importEcdhPublicKey(peerBundle.ecdhPub);
      return deriveDirectionKey(ownKeys.ecdh.privateKey, peerPub, chatId, senderId, recipientId);
    })();
    dirKeyCache.set(key, cached);
  }
  return cached;
}

export function clearDirectionKeyCache(): void {
  dirKeyCache.clear();
}

/* ------------------------------------------------------------------ */
/* fingerprints / verification                                         */
/* ------------------------------------------------------------------ */

export async function fingerprintHexOf(bundle: PublicKeyBundle): Promise<string> {
  return bytesToHex(await accountFingerprint(bundle));
}

/**
 * Resolve verification state for a contact against the peer's CURRENT
 * server-published bundle:
 *  - no pin          -> never verified
 *  - pin == current  -> verified
 *  - pin != current  -> key material changed after verification; suspend
 */
export function resolveVerification(
  pinnedFingerprint: string | null,
  currentFingerprint: string,
): VerificationState {
  if (!pinnedFingerprint) return 'unverified';
  return pinnedFingerprint === currentFingerprint ? 'verified' : 'key_changed';
}

/** Pairwise safety code shown to both users for manual comparison. */
export async function computeSafetyCode(ownBundle: PublicKeyBundle, peerBundle: PublicKeyBundle): Promise<string> {
  const [fpOwn, fpPeer] = await Promise.all([accountFingerprint(ownBundle), accountFingerprint(peerBundle)]);
  return safetyCode(fpOwn, fpPeer);
}

/* ------------------------------------------------------------------ */
/* encrypt / decrypt pipeline                                          */
/* ------------------------------------------------------------------ */

export async function encryptForPeer(
  ownKeys: AccountKeyPair,
  ownUserId: string,
  peerBundle: PublicKeyBundle,
  peerUserId: string,
  peerFingerprintHex: string,
  chatId: string,
  plaintext: string,
): Promise<Envelope> {
  const messageId = newUuid();
  const dirKey = await getDirectionKey(ownKeys, peerBundle, chatId, ownUserId, peerUserId, peerFingerprintHex);
  const parts = { chatId, senderId: ownUserId, messageId, clientSentAt: Date.now() };
  const { iv, ciphertext } = await encryptMessage(dirKey, parts, plaintext);
  return makeEnvelope({ ...parts, iv }, ciphertext);
}

export type DecryptOutcome =
  | { ok: true; plaintext: string }
  | { ok: false; reason: 'invalid_envelope' | 'bad_bundle' | 'decrypt_failed' };

/**
 * Validate, verify and decrypt an incoming envelope. Any failure means
 * the message must NOT be acknowledged — a tampered or malformed
 * ciphertext is rejected silently.
 */
export async function decryptFromPeer(
  ownKeys: AccountKeyPair,
  ownUserId: string,
  peerUserId: string,
  senderBundle: PublicKeyBundle,
  senderFingerprintHex: string,
  rawEnvelope: unknown,
): Promise<DecryptOutcome> {
  const parsed = validateEnvelope(rawEnvelope);
  if (!parsed.ok) return { ok: false, reason: 'invalid_envelope' };
  if (!(await verifyKeyBundle(senderBundle))) return { ok: false, reason: 'bad_bundle' };
  try {
    // the recipient of the direction key depends on direction: for incoming
    // messages it's us; for our own outgoing copies it's the peer
    const recipientId = parsed.envelope.senderId === ownUserId ? peerUserId : ownUserId;
    const dirKey = await getDirectionKey(
      ownKeys,
      senderBundle,
      parsed.envelope.chatId,
      parsed.envelope.senderId,
      recipientId,
      senderFingerprintHex,
    );
    const plaintext = await decryptMessage(dirKey, parsed.envelope);
    return { ok: true, plaintext };
  } catch {
    return { ok: false, reason: 'decrypt_failed' };
  }
}

/* ------------------------------------------------------------------ */
/* account key lifecycle                                               */
/* ------------------------------------------------------------------ */

export async function generateAndBundle(userId: string): Promise<{ keys: AccountKeyPair; bundle: PublicKeyBundle }> {
  const keys = await generateAccountKeys();
  const bundle = await buildKeyBundle(userId, keys);
  return { keys, bundle };
}

export { buildKeyBundle };
