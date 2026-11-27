/**
 * Message envelope v1 — versioned wire format.
 *
 * Exact byte encoding of the authenticated header (used as AES-GCM AAD),
 * identical on both clients:
 *
 *   AAD = v || chatId || senderId || messageId || iv || clientSentAt
 *
 *   v            1 byte   — protocol version, always 0x01
 *   chatId       16 bytes — conversation UUID as raw bytes (dashes stripped)
 *   senderId     16 bytes — sender account UUID as raw bytes
 *   messageId    16 bytes — stable client-generated message UUID as raw bytes
 *   iv           12 bytes — AES-GCM initialization vector for this message
 *   clientSentAt 8 bytes  — sender clock, Unix ms, unsigned big-endian uint64
 *
 *   Total: 69 bytes (1 + 16 + 16 + 16 + 12 + 8)
 *
 * The wire format is JSON; binary fields are standard base64. The relay
 * stores this envelope opaquely and never sees plaintext or key material.
 * The relay's own acceptance timestamp is server-side metadata and is
 * deliberately NOT part of the authenticated header.
 */

import {
  base64ToBytes,
  bytesToBase64,
  concatBytes,
  isUuid,
  u64beEncode,
  uuidToBytes,
} from './util.ts';

export const ENVELOPE_VERSION = 1;
export const IV_LENGTH = 12;
export const MAX_CIPHERTEXT_BYTES = 64 * 1024;

export interface Envelope {
  v: number;
  chatId: string;
  senderId: string;
  messageId: string;
  /** base64, 12 bytes when decoded */
  iv: string;
  clientSentAt: number;
  /** base64, AES-GCM ciphertext + tag */
  ct: string;
}

export interface EnvelopeParts {
  chatId: string;
  senderId: string;
  messageId: string;
  iv: Uint8Array;
  clientSentAt: number;
}

/** Build the exact 53-byte authenticated header for envelope v1. */
export function encodeAad(parts: EnvelopeParts): Uint8Array {
  const v = new Uint8Array([ENVELOPE_VERSION]);
  return concatBytes(
    v,
    uuidToBytes(parts.chatId),
    uuidToBytes(parts.senderId),
    uuidToBytes(parts.messageId),
    parts.iv,
    u64beEncode(parts.clientSentAt),
  );
}

/** AAD for an already-parsed wire envelope. */
export function aadForEnvelope(env: Envelope): Uint8Array {
  return encodeAad({
    chatId: env.chatId,
    senderId: env.senderId,
    messageId: env.messageId,
    iv: base64ToBytes(env.iv),
    clientSentAt: env.clientSentAt,
  });
}

export function makeEnvelope(parts: EnvelopeParts, ciphertext: Uint8Array): Envelope {
  return {
    v: ENVELOPE_VERSION,
    chatId: parts.chatId,
    senderId: parts.senderId,
    messageId: parts.messageId,
    iv: bytesToBase64(parts.iv),
    clientSentAt: parts.clientSentAt,
    ct: bytesToBase64(ciphertext),
  };
}

export type EnvelopeValidation =
  | { ok: true; envelope: Envelope }
  | { ok: false; error: string };

/**
 * Strict structural validation of a wire envelope. Checks every field's
 * shape and size. Does NOT verify the GCM tag — that requires the key.
 */
export function validateEnvelope(raw: unknown): EnvelopeValidation {
  if (typeof raw !== 'object' || raw === null) return { ok: false, error: 'not an object' };
  const e = raw as Record<string, unknown>;

  if (e['v'] !== ENVELOPE_VERSION) return { ok: false, error: 'unsupported version' };
  if (!isUuid(e['chatId'])) return { ok: false, error: 'bad chatId' };
  if (!isUuid(e['senderId'])) return { ok: false, error: 'bad senderId' };
  if (!isUuid(e['messageId'])) return { ok: false, error: 'bad messageId' };
  if (typeof e['iv'] !== 'string') return { ok: false, error: 'bad iv' };
  if (typeof e['ct'] !== 'string') return { ok: false, error: 'bad ct' };
  if (
    typeof e['clientSentAt'] !== 'number' ||
    !Number.isSafeInteger(e['clientSentAt']) ||
    e['clientSentAt'] < 0
  ) {
    return { ok: false, error: 'bad clientSentAt' };
  }

  let iv: Uint8Array;
  let ct: Uint8Array;
  try {
    iv = base64ToBytes(e['iv']);
    ct = base64ToBytes(e['ct']);
  } catch {
    return { ok: false, error: 'bad base64' };
  }
  if (iv.length !== IV_LENGTH) return { ok: false, error: 'iv must be 12 bytes' };
  if (ct.length === 0) return { ok: false, error: 'empty ciphertext' };
  if (ct.length > MAX_CIPHERTEXT_BYTES) return { ok: false, error: 'ciphertext too large' };

  return {
    ok: true,
    envelope: {
      v: ENVELOPE_VERSION,
      chatId: (e['chatId'] as string).toLowerCase(),
      senderId: (e['senderId'] as string).toLowerCase(),
      messageId: (e['messageId'] as string).toLowerCase(),
      iv: e['iv'],
      clientSentAt: e['clientSentAt'],
      ct: e['ct'],
    },
  };
}
