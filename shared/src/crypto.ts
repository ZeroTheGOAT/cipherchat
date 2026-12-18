/**
 * Cryptographic core — runs identically in the browser and Node 20+
 * (both expose globalThis.crypto.subtle).
 *
 * Design (see docs/crypto-format.md):
 *  - Each account holds a P-256 ECDH key pair and a P-256 ECDSA signing
 *    key pair, generated in the browser with non-extractable private keys
 *    and stored in IndexedDB.
 *  - The ECDSA key signs the ECDH public key, binding the two together in
 *    the published key bundle.
 *  - A conversation derives two direction-specific AES-GCM-256 keys from
 *    the static ECDH shared secret using HKDF-SHA-256, with the direction,
 *    account ids and chat id in the HKDF info string.
 *  - Every message uses a fresh random 96-bit IV; the envelope header is
 *    authenticated as AAD.
 *
 * Known limitation, documented for the report: static ECDH gives no
 * forward secrecy. X3DH + Double Ratchet is future work.
 */

import {
  base64ToBytes,
  bytesToBase64,
  bytesToHex,
  concatBytes,
  constantTimeEqual,
  utf8Decode,
  utf8Encode,
  uuidToBytes,
} from './util.ts';
import { aadForEnvelope, type Envelope, type EnvelopeParts, encodeAad } from './envelope.ts';

const subtle = () => globalThis.crypto.subtle;

/* ------------------------------------------------------------------ */
/* Account keys                                                        */
/* ------------------------------------------------------------------ */

export interface AccountKeyPair {
  ecdh: CryptoKeyPair;
  ecdsa: CryptoKeyPair;
}

export interface PublicKeyBundle {
  accountId: string;
  /** JWK of the ECDH P-256 public key */
  ecdhPub: JsonWebKey;
  /** JWK of the ECDSA P-256 public key */
  ecdsaPub: JsonWebKey;
  /** base64 ECDSA signature over the key-binding payload */
  bindingSig: string;
}

/**
 * Generate both key pairs. Private keys are non-extractable; per the
 * WebCrypto spec the public keys remain exportable regardless.
 */
export async function generateAccountKeys(): Promise<AccountKeyPair> {
  const ecdh = await subtle().generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, [
    'deriveBits',
  ]);
  const ecdsa = await subtle().generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign', 'verify'],
  );
  return { ecdh, ecdsa };
}

/** Canonical bytes signed to bind the ECDH key to the signing key and account. */
export async function keyBindingPayload(
  accountId: string,
  ecdhPubJwk: JsonWebKey,
  ecdsaPubJwk: JsonWebKey,
): Promise<Uint8Array> {
  const x1 = base64UrlToBytes(requiredJwkParam(ecdhPubJwk, 'x'));
  const y1 = base64UrlToBytes(requiredJwkParam(ecdhPubJwk, 'y'));
  const x2 = base64UrlToBytes(requiredJwkParam(ecdsaPubJwk, 'x'));
  const y2 = base64UrlToBytes(requiredJwkParam(ecdsaPubJwk, 'y'));
  return concatBytes(utf8Encode('relayview:keybind:v1'), uuidToBytes(accountId), x1, y1, x2, y2);
}

export async function exportPublicKey(key: CryptoKey): Promise<JsonWebKey> {
  return (await subtle().exportKey('jwk', key)) as JsonWebKey;
}

/** Build the publishable bundle: export both public keys and sign the binding payload. */
export async function buildKeyBundle(
  accountId: string,
  keys: AccountKeyPair,
): Promise<PublicKeyBundle> {
  const ecdhPub = await exportPublicKey(keys.ecdh.publicKey);
  const ecdsaPub = await exportPublicKey(keys.ecdsa.publicKey);
  const payload = await keyBindingPayload(accountId, ecdhPub, ecdsaPub);
  const sig = await subtle().sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    keys.ecdsa.privateKey,
    payload as BufferSource,
  );
  return { accountId, ecdhPub, ecdsaPub, bindingSig: bytesToBase64(new Uint8Array(sig)) };
}

export async function importEcdsaPublicKey(jwk: JsonWebKey): Promise<CryptoKey> {
  return subtle().importKey(
    'jwk',
    jwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['verify'],
  );
}

export async function importEcdhPublicKey(jwk: JsonWebKey): Promise<CryptoKey> {
  return subtle().importKey('jwk', jwk, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
}

/** Verify a received bundle's binding signature before trusting it. */
export async function verifyKeyBundle(bundle: PublicKeyBundle): Promise<boolean> {
  try {
    if (bundle.accountId && bundle.ecdhPub && bundle.ecdsaPub && bundle.bindingSig) {
      const payload = await keyBindingPayload(bundle.accountId, bundle.ecdhPub, bundle.ecdsaPub);
      const verifyKey = await importEcdsaPublicKey(bundle.ecdsaPub);
      return await subtle().verify(
        { name: 'ECDSA', hash: 'SHA-256' },
        verifyKey,
        base64ToBytes(bundle.bindingSig) as BufferSource,
        payload as BufferSource,
      );
    }
    return false;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* Direction keys (ECDH + HKDF)                                        */
/* ------------------------------------------------------------------ */

const HKDF_SALT = new Uint8Array(32); // fixed zero salt; context separation lives in info

function directionInfo(chatId: string, senderId: string, recipientId: string): Uint8Array {
  return utf8Encode(`relayview:v1:chat:${chatId}:dir:${senderId}>${recipientId}`);
}

/**
 * Derive the AES-GCM-256 direction key for messages flowing
 * senderId -> recipientId inside chatId. Both endpoints compute the
 * identical key because ECDH agreement is symmetric.
 */
export async function deriveDirectionKey(
  ownEcdhPrivate: CryptoKey,
  peerEcdhPublic: CryptoKey,
  chatId: string,
  senderId: string,
  recipientId: string,
): Promise<CryptoKey> {
  const sharedBits = await subtle().deriveBits(
    { name: 'ECDH', public: peerEcdhPublic },
    ownEcdhPrivate,
    256,
  );
  const hkdfKey = await subtle().importKey('raw', sharedBits, 'HKDF', false, ['deriveKey']);
  return subtle().deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: HKDF_SALT as BufferSource,
      info: directionInfo(chatId, senderId, recipientId) as BufferSource,
    },
    hkdfKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/* ------------------------------------------------------------------ */
/* Message encryption                                                  */
/* ------------------------------------------------------------------ */

/** Encrypt utf-8 plaintext under the direction key. Returns parts ready for makeEnvelope(). */
export async function encryptMessage(
  directionKey: CryptoKey,
  parts: Omit<EnvelopeParts, 'iv'>,
  plaintext: string,
): Promise<{ iv: Uint8Array; ciphertext: Uint8Array }> {
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const aad = encodeAad({ ...parts, iv });
  const ct = await subtle().encrypt(
    { name: 'AES-GCM', iv: iv as BufferSource, additionalData: aad as BufferSource },
    directionKey,
    utf8Encode(plaintext) as BufferSource,
  );
  return { iv, ciphertext: new Uint8Array(ct) };
}

/** Decrypt an envelope. Throws if the tag or any authenticated header byte fails verification. */
export async function decryptMessage(
  directionKey: CryptoKey,
  envelope: Envelope,
): Promise<string> {
  const aad = aadForEnvelope(envelope);
  const pt = await subtle().decrypt(
    {
      name: 'AES-GCM',
      iv: base64ToBytes(envelope.iv) as BufferSource,
      additionalData: aad as BufferSource,
    },
    directionKey,
    base64ToBytes(envelope.ct) as BufferSource,
  );
  return utf8Decode(new Uint8Array(pt));
}

/* ------------------------------------------------------------------ */
/* Fingerprints and safety codes                                       */
/* ------------------------------------------------------------------ */

/**
 * Per-account key fingerprint: SHA-256 over a canonical encoding of the
 * account id and both public keys. Binds the bundle to the account.
 */
export async function accountFingerprint(bundle: PublicKeyBundle): Promise<Uint8Array> {
  const x1 = base64UrlToBytes(requiredJwkParam(bundle.ecdhPub, 'x'));
  const y1 = base64UrlToBytes(requiredJwkParam(bundle.ecdhPub, 'y'));
  const x2 = base64UrlToBytes(requiredJwkParam(bundle.ecdsaPub, 'x'));
  const y2 = base64UrlToBytes(requiredJwkParam(bundle.ecdsaPub, 'y'));
  const payload = concatBytes(
    utf8Encode('relayview:fingerprint:v1'),
    uuidToBytes(bundle.accountId),
    x1,
    y1,
    x2,
    y2,
  );
  const digest = await subtle().digest('SHA-256', payload as BufferSource);
  return new Uint8Array(digest);
}

/**
 * Pairwise safety code: both parties compute the same 30-digit code from
 * their two account fingerprints, ordered canonically so it doesn't
 * matter who is verifying whom. Rendered as six groups of five digits.
 */
export async function safetyCode(fpA: Uint8Array, fpB: Uint8Array): Promise<string> {
  const cmp = compareBytes(fpA, fpB);
  const [lo, hi] = cmp <= 0 ? [fpA, fpB] : [fpB, fpA];
  const digest = await subtle().digest(
    'SHA-256',
    concatBytes(utf8Encode('relayview:safety:v1'), lo, hi) as BufferSource,
  );
  const bytes = new Uint8Array(digest);
  const groups: string[] = [];
  for (let i = 0; i < 6; i++) {
    const view = new DataView(bytes.buffer, i * 4, 4);
    const n = view.getUint32(0, false) % 100000;
    groups.push(n.toString().padStart(5, '0'));
  }
  return groups.join(' ');
}

/** Hex rendering of a fingerprint for display/debug. */
export function fingerprintHex(fp: Uint8Array): string {
  return bytesToHex(fp);
}

export function fingerprintsEqual(a: Uint8Array, b: Uint8Array): boolean {
  return constantTimeEqual(a, b);
}

/* ------------------------------------------------------------------ */
/* Per-file encrypted media / attachments (AES-GCM-256)                */
/* ------------------------------------------------------------------ */

export interface EncryptedMediaResult {
  ciphertext: Uint8Array;
  keyB64: string;
  ivB64: string;
  sha256B64: string;
}

/**
 * Encrypt arbitrary file/media bytes with a freshly generated 256-bit
 * AES-GCM key and 96-bit IV. Also returns SHA-256 of the ciphertext so
 * recipients can verify blob integrity before decryption.
 */
export async function encryptMediaBytes(plaintext: Uint8Array): Promise<EncryptedMediaResult> {
  const key = await subtle().generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
  const rawKey = new Uint8Array(await subtle().exportKey('raw', key));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(
    await subtle().encrypt({ name: 'AES-GCM', iv: iv as BufferSource }, key, plaintext as BufferSource),
  );
  const digest = new Uint8Array(await subtle().digest('SHA-256', ct as BufferSource));
  return {
    ciphertext: ct,
    keyB64: bytesToBase64(rawKey),
    ivB64: bytesToBase64(iv),
    sha256B64: bytesToBase64(digest),
  };
}

/**
 * Decrypt an encrypted media/file blob using the key & IV delivered inside
 * the end-to-end encrypted message envelope. Verifies ciphertext SHA-256 first.
 */
export async function decryptMediaBytes(
  ciphertext: Uint8Array,
  keyB64: string,
  ivB64: string,
  expectedSha256B64?: string,
): Promise<Uint8Array> {
  if (expectedSha256B64) {
    const actual = new Uint8Array(await subtle().digest('SHA-256', ciphertext as BufferSource));
    const expected = base64ToBytes(expectedSha256B64);
    if (!constantTimeEqual(actual, expected)) {
      throw new Error('media_integrity_mismatch');
    }
  }
  const key = await subtle().importKey(
    'raw',
    base64ToBytes(keyB64) as BufferSource,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt'],
  );
  const pt = await subtle().decrypt(
    { name: 'AES-GCM', iv: base64ToBytes(ivB64) as BufferSource },
    key,
    ciphertext as BufferSource,
  );
  return new Uint8Array(pt);
}

/* ------------------------------------------------------------------ */
/* Group Sender Keys (E2EE group chats)                                */
/* ------------------------------------------------------------------ */

export function generateSenderKey(): Uint8Array {
  return globalThis.crypto.getRandomValues(new Uint8Array(32));
}

async function deriveGroupKeyWrapKey(
  ownEcdhPrivate: CryptoKey,
  peerEcdhPublic: CryptoKey,
  groupId: string,
  senderId: string,
  recipientId: string,
): Promise<CryptoKey> {
  const sharedBits = await subtle().deriveBits(
    { name: 'ECDH', public: peerEcdhPublic },
    ownEcdhPrivate,
    256,
  );
  const hkdfKey = await subtle().importKey('raw', sharedBits, 'HKDF', false, ['deriveKey']);
  const info = utf8Encode(`cipherchat:v1:groupkey:${groupId}:${senderId}>${recipientId}`);
  return subtle().deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: HKDF_SALT as BufferSource, info: info as BufferSource },
    hkdfKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/** Wrap a 32-byte group Sender Key for one member using pairwise ECDH + HKDF. */
export async function wrapSenderKeyForMember(
  ownEcdhPrivate: CryptoKey,
  memberEcdhPublic: CryptoKey,
  groupId: string,
  senderId: string,
  recipientId: string,
  senderKeyRaw: Uint8Array,
): Promise<{ ivB64: string; ctB64: string }> {
  const wrapKey = await deriveGroupKeyWrapKey(ownEcdhPrivate, memberEcdhPublic, groupId, senderId, recipientId);
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const ct = await subtle().encrypt(
    { name: 'AES-GCM', iv: iv as BufferSource },
    wrapKey,
    senderKeyRaw as BufferSource,
  );
  return { ivB64: bytesToBase64(iv), ctB64: bytesToBase64(new Uint8Array(ct)) };
}

/** Unwrap a member's 32-byte group Sender Key using pairwise ECDH + HKDF. */
export async function unwrapSenderKeyFromMember(
  ownEcdhPrivate: CryptoKey,
  senderEcdhPublic: CryptoKey,
  groupId: string,
  senderId: string,
  recipientId: string,
  wrapped: { ivB64: string; ctB64: string },
): Promise<Uint8Array> {
  const wrapKey = await deriveGroupKeyWrapKey(ownEcdhPrivate, senderEcdhPublic, groupId, senderId, recipientId);
  const pt = await subtle().decrypt(
    { name: 'AES-GCM', iv: base64ToBytes(wrapped.ivB64) as BufferSource },
    wrapKey,
    base64ToBytes(wrapped.ctB64) as BufferSource,
  );
  return new Uint8Array(pt);
}

/** Encrypt a group message once under the sender's Sender Key (AAD binds group/sender/msg). */
export async function encryptGroupMessage(
  senderKeyRaw: Uint8Array,
  parts: Omit<EnvelopeParts, 'iv'>,
  plaintext: string,
): Promise<{ iv: Uint8Array; ciphertext: Uint8Array }> {
  const key = await subtle().importKey(
    'raw',
    senderKeyRaw as BufferSource,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt'],
  );
  return encryptMessage(key, parts, plaintext);
}

/** Decrypt a group message under the sender's unwrapped Sender Key. */
export async function decryptGroupMessage(
  senderKeyRaw: Uint8Array,
  envelope: Envelope,
): Promise<string> {
  const key = await subtle().importKey(
    'raw',
    senderKeyRaw as BufferSource,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt'],
  );
  return decryptMessage(key, envelope);
}

/* ------------------------------------------------------------------ */
/* Encrypted chat backup & recovery key                                */
/* ------------------------------------------------------------------ */

const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** Generate a human-readable 160-bit recovery key (8 groups of 4 chars). */
export function generateRecoveryKey(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(32));
  const chars: string[] = [];
  for (let i = 0; i < 32; i++) {
    chars.push(RECOVERY_ALPHABET[(bytes[i] ?? 0) & 31]!);
  }
  const groups: string[] = [];
  for (let i = 0; i < 32; i += 4) {
    groups.push(chars.slice(i, i + 4).join(''));
  }
  return groups.join('-');
}

export interface EncryptedBackupFile {
  v: 1;
  app: 'CipherChat';
  alg: 'PBKDF2-SHA256+AES-256-GCM';
  iter: number;
  createdAt: string;
  saltB64: string;
  ivB64: string;
  ctB64: string;
}

const BACKUP_ITERATIONS = 100_000;

async function deriveBackupKey(recoveryKey: string, salt: Uint8Array, iter: number): Promise<CryptoKey> {
  const normalized = recoveryKey.replace(/[\s-]/g, '').toUpperCase();
  const baseKey = await subtle().importKey(
    'raw',
    utf8Encode(normalized) as BufferSource,
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return subtle().deriveKey(
    { name: 'PBKDF2', salt: salt as BufferSource, iterations: iter, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function encryptBackup(plaintextJson: string, recoveryKey: string): Promise<EncryptedBackupFile> {
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveBackupKey(recoveryKey, salt, BACKUP_ITERATIONS);
  const ct = await subtle().encrypt(
    { name: 'AES-GCM', iv: iv as BufferSource },
    key,
    utf8Encode(plaintextJson) as BufferSource,
  );
  return {
    v: 1,
    app: 'CipherChat',
    alg: 'PBKDF2-SHA256+AES-256-GCM',
    iter: BACKUP_ITERATIONS,
    createdAt: new Date().toISOString(),
    saltB64: bytesToBase64(salt),
    ivB64: bytesToBase64(iv),
    ctB64: bytesToBase64(new Uint8Array(ct)),
  };
}

export async function decryptBackup(backup: EncryptedBackupFile, recoveryKey: string): Promise<string> {
  if (backup.v !== 1 || !backup.saltB64 || !backup.ivB64 || !backup.ctB64) {
    throw new Error('invalid_backup_format');
  }
  const key = await deriveBackupKey(recoveryKey, base64ToBytes(backup.saltB64), backup.iter || BACKUP_ITERATIONS);
  const pt = await subtle().decrypt(
    { name: 'AES-GCM', iv: base64ToBytes(backup.ivB64) as BufferSource },
    key,
    base64ToBytes(backup.ctB64) as BufferSource,
  );
  return utf8Decode(new Uint8Array(pt));
}

/* ------------------------------------------------------------------ */
/* internal helpers                                                    */
/* ------------------------------------------------------------------ */

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d;
  }
  return a.length - b.length;
}

function requiredJwkParam(jwk: JsonWebKey, name: 'x' | 'y'): string {
  const v = jwk[name];
  if (typeof v !== 'string' || v.length === 0) throw new Error(`jwk missing ${name}`);
  return v;
}

export function base64UrlToBytes(b64url: string): Uint8Array {
  const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  return base64ToBytes(padded);
}

/* ------------------------------------------------------------------ */
/* Context-Verified Encrypted Message Unlocking (local Q&A PBKDF2)    */
/* ------------------------------------------------------------------ */

export interface ContextLockedCiphertext {
  saltB64: string;
  ivB64: string;
  ctB64: string;
  iterations: number;
}

const CONTEXT_LOCK_ITERATIONS = 100_000;

/** Normalize a sender/receiver answer for deterministic local key derivation. */
export function normalizeContextAnswer(answer: string): string {
  return answer.trim().replace(/\s+/g, ' ').toLowerCase();
}

async function deriveContextKey(
  normalizedAnswer: string,
  salt: Uint8Array,
  iterations: number,
): Promise<CryptoKey> {
  const base = await subtle().importKey(
    'raw',
    utf8Encode(normalizedAnswer) as BufferSource,
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return subtle().deriveKey(
    {
      name: 'PBKDF2',
      salt: salt as BufferSource,
      iterations,
      hash: 'SHA-256',
    },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/**
 * Encrypt plaintext (message text or JSON-encoded media metadata/key) locally
 * using a key derived from the normalized answer. The server never sees the
 * answer or plaintext.
 */
export async function encryptContextLockedPayload(
  plaintext: string,
  answer: string,
): Promise<ContextLockedCiphertext> {
  const normalized = normalizeContextAnswer(answer);
  if (!normalized) throw new Error('empty_context_answer');
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveContextKey(normalized, salt, CONTEXT_LOCK_ITERATIONS);
  const ct = await subtle().encrypt(
    { name: 'AES-GCM', iv: iv as BufferSource },
    key,
    utf8Encode(plaintext) as BufferSource,
  );
  return {
    saltB64: bytesToBase64(salt),
    ivB64: bytesToBase64(iv),
    ctB64: bytesToBase64(new Uint8Array(ct)),
    iterations: CONTEXT_LOCK_ITERATIONS,
  };
}

/**
 * Attempt to unlock a context-locked payload locally with the given answer.
 * Returns the decrypted plaintext if correct, or null if authentication fails.
 */
export async function decryptContextLockedPayload(
  locked: ContextLockedCiphertext,
  answer: string,
): Promise<string | null> {
  const normalized = normalizeContextAnswer(answer);
  if (!normalized) return null;
  try {
    const key = await deriveContextKey(
      normalized,
      base64ToBytes(locked.saltB64),
      locked.iterations || CONTEXT_LOCK_ITERATIONS,
    );
    const pt = await subtle().decrypt(
      { name: 'AES-GCM', iv: base64ToBytes(locked.ivB64) as BufferSource },
      key,
      base64ToBytes(locked.ctB64) as BufferSource,
    );
    return utf8Decode(new Uint8Array(pt));
  } catch {
    return null;
  }
}
