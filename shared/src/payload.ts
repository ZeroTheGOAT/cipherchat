/**
 * Structured message payload encoded inside the AES-GCM encrypted plaintext.
 * Backward-compatible with legacy plain UTF-8 text strings: any decrypted
 * string that is not a versioned CipherChat JSON payload decodes as plain text.
 */

import { isUuid } from './util.ts';

export const PHOTO_VIEW_SECONDS = [5, 10, 30] as const;
export type ViewOnce = true | (typeof PHOTO_VIEW_SECONDS)[number];

interface PayloadHeader {
  __cc: 1;
  replyToId?: string;
  sensitive?: boolean;
}

export interface TextPayload extends PayloadHeader {
  kind: 'text';
  text: string;
}

export interface MediaPayload extends PayloadHeader {
  kind: 'media';
  mediaId: string;
  fileName: string;
  mimeType: string;
  size: number;
  /** base64 raw 32-byte AES-GCM-256 key generated per file */
  keyB64: string;
  /** base64 12-byte AES-GCM IV */
  ivB64: string;
  /** base64 SHA-256 digest of the encrypted ciphertext blob */
  sha256B64: string;
  caption?: string;
  viewOnce?: ViewOnce;
  durationSeconds?: number;
}

export interface ContextLockedPayload extends PayloadHeader {
  kind: 'context_locked';
  question: string;
  saltB64: string;
  ivB64: string;
  ctB64: string;
  iterations: number;
  lockedKind: 'text' | 'media';
  fileName?: string;
  mimeType?: string;
  size?: number;
}

export interface EditPayload {
  __cc: 1;
  kind: 'edit';
  targetMessageId: string;
  newText: string;
  editedAt: number;
}

export interface DeletePayload {
  __cc: 1;
  kind: 'delete';
  targetMessageId: string;
}

export interface ReactionPayload {
  __cc: 1;
  kind: 'reaction';
  targetMessageId: string;
  emoji: string;
  action: 'add' | 'remove';
}

export type ControlPayload = EditPayload | DeletePayload | ReactionPayload;
export type DisplayPayload = TextPayload | MediaPayload | ContextLockedPayload;
export type MessagePayload = DisplayPayload | ControlPayload;

export type MediaCategory = 'image' | 'video' | 'audio' | 'file';

export function isControlPayload(payload: MessagePayload): payload is ControlPayload {
  return payload.kind === 'edit' || payload.kind === 'delete' || payload.kind === 'reaction';
}

export function encodeTextPayload(text: string, replyToId?: string, sensitive?: boolean): string {
  const payload: TextPayload = {
    __cc: 1,
    kind: 'text',
    text,
    ...(replyToId ? { replyToId } : {}),
    ...(sensitive ? { sensitive: true } : {}),
  };
  return JSON.stringify(payload);
}

export function encodeMediaPayload(media: Omit<MediaPayload, '__cc' | 'kind'>): string {
  const payload: MediaPayload = { __cc: 1, kind: 'media', ...media };
  return JSON.stringify(payload);
}

export function encodeContextLockedPayload(locked: Omit<ContextLockedPayload, '__cc' | 'kind'>): string {
  const payload: ContextLockedPayload = { __cc: 1, kind: 'context_locked', ...locked };
  return JSON.stringify(payload);
}

export function encodeEditPayload(targetMessageId: string, newText: string, editedAt = Date.now()): string {
  const payload: EditPayload = { __cc: 1, kind: 'edit', targetMessageId, newText, editedAt };
  return JSON.stringify(payload);
}

export function encodeDeletePayload(targetMessageId: string): string {
  const payload: DeletePayload = { __cc: 1, kind: 'delete', targetMessageId };
  return JSON.stringify(payload);
}

export function encodeReactionPayload(targetMessageId: string, emoji: string, action: 'add' | 'remove'): string {
  const payload: ReactionPayload = { __cc: 1, kind: 'reaction', targetMessageId, emoji, action };
  return JSON.stringify(payload);
}

export function decodeMessagePayload(raw: string): MessagePayload {
  if (raw.startsWith('{')) {
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (parsed && parsed['__cc'] === 1) {
        const reply = isUuid(parsed['replyToId']) ? { replyToId: parsed['replyToId'] } : {};
        const sensitive = parsed['sensitive'] === true ? { sensitive: true as const } : {};

        if (parsed['kind'] === 'text' && typeof parsed['text'] === 'string') {
          return { __cc: 1, kind: 'text', text: parsed['text'], ...reply, ...sensitive };
        }
        if (
          parsed['kind'] === 'media' &&
          typeof parsed['mediaId'] === 'string' &&
          typeof parsed['fileName'] === 'string' &&
          typeof parsed['mimeType'] === 'string' &&
          typeof parsed['size'] === 'number' &&
          typeof parsed['keyB64'] === 'string' &&
          typeof parsed['ivB64'] === 'string' &&
          typeof parsed['sha256B64'] === 'string'
        ) {
          const category = mediaCategory(parsed['mimeType']);
          const viewOnce = category === 'image'
            ? PHOTO_VIEW_SECONDS.find((seconds) => seconds === parsed['viewOnce'])
            : (category === 'video' || category === 'audio') && parsed['viewOnce'] === true ? true : undefined;
          const duration = parsed['durationSeconds'];
          const durationSeconds = category === 'audio' && typeof duration === 'number' && Number.isFinite(duration) && duration > 0
            ? duration
            : undefined;
          return {
            __cc: 1,
            kind: 'media',
            mediaId: parsed['mediaId'],
            fileName: parsed['fileName'],
            mimeType: parsed['mimeType'],
            size: parsed['size'],
            keyB64: parsed['keyB64'],
            ivB64: parsed['ivB64'],
            sha256B64: parsed['sha256B64'],
            caption: typeof parsed['caption'] === 'string' ? parsed['caption'] : undefined,
            ...reply,
            ...sensitive,
            ...(viewOnce ? { viewOnce } : {}),
            ...(durationSeconds ? { durationSeconds } : {}),
          };
        }
        if (
          parsed['kind'] === 'context_locked' &&
          typeof parsed['question'] === 'string' &&
          typeof parsed['saltB64'] === 'string' &&
          typeof parsed['ivB64'] === 'string' &&
          typeof parsed['ctB64'] === 'string' &&
          typeof parsed['iterations'] === 'number' &&
          (parsed['lockedKind'] === 'text' || parsed['lockedKind'] === 'media')
        ) {
          return {
            __cc: 1,
            kind: 'context_locked',
            question: parsed['question'],
            saltB64: parsed['saltB64'],
            ivB64: parsed['ivB64'],
            ctB64: parsed['ctB64'],
            iterations: parsed['iterations'],
            lockedKind: parsed['lockedKind'],
            fileName: typeof parsed['fileName'] === 'string' ? parsed['fileName'] : undefined,
            mimeType: typeof parsed['mimeType'] === 'string' ? parsed['mimeType'] : undefined,
            size: typeof parsed['size'] === 'number' ? parsed['size'] : undefined,
            ...reply,
            ...sensitive,
          };
        }
        if (
          parsed['kind'] === 'edit' &&
          isUuid(parsed['targetMessageId']) &&
          typeof parsed['newText'] === 'string' &&
          typeof parsed['editedAt'] === 'number'
        ) {
          return {
            __cc: 1,
            kind: 'edit',
            targetMessageId: parsed['targetMessageId'],
            newText: parsed['newText'],
            editedAt: parsed['editedAt'],
          };
        }
        if (parsed['kind'] === 'delete' && isUuid(parsed['targetMessageId'])) {
          return {
            __cc: 1,
            kind: 'delete',
            targetMessageId: parsed['targetMessageId'],
          };
        }
        if (
          parsed['kind'] === 'reaction' &&
          isUuid(parsed['targetMessageId']) &&
          typeof parsed['emoji'] === 'string' &&
          parsed['emoji'].length > 0 &&
          parsed['emoji'].length <= 16 &&
          (parsed['action'] === 'add' || parsed['action'] === 'remove')
        ) {
          return {
            __cc: 1,
            kind: 'reaction',
            targetMessageId: parsed['targetMessageId'],
            emoji: parsed['emoji'],
            action: parsed['action'],
          };
        }
      }
    } catch {
      // fall through to plain text
    }
  }
  return { __cc: 1, kind: 'text', text: raw };
}

export function mediaCategory(mimeType: string): MediaCategory {
  const m = mimeType.toLowerCase();
  if (m.startsWith('image/')) return 'image';
  if (m.startsWith('video/')) return 'video';
  if (m.startsWith('audio/')) return 'audio';
  return 'file';
}

export function previewTextForPayload(payload: MessagePayload): string {
  if (payload.kind === 'text') {
    return payload.sensitive ? 'Sensitive message' : payload.text;
  }
  if (payload.kind === 'context_locked') {
    return payload.lockedKind === 'media'
      ? `Locked document: ${payload.fileName ?? 'File'}`
      : 'Locked message';
  }
  if (isControlPayload(payload)) return '';
  const cat = mediaCategory(payload.mimeType);
  const label =
    cat === 'image' ? 'Photo' : cat === 'video' ? 'Video' : cat === 'audio' ? 'Audio' : payload.fileName;
  if (payload.viewOnce) return label;
  return payload.caption ? `${label}: ${payload.caption}` : label;
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
