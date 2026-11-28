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

export type MessagePayload = TextPayload | MediaPayload;

export type MediaCategory = 'image' | 'video' | 'audio' | 'file';

export function encodeTextPayload(text: string, replyToId?: string): string {
  const payload: TextPayload = { __cc: 1, kind: 'text', text, replyToId };
  return JSON.stringify(payload);
}

export function encodeMediaPayload(media: Omit<MediaPayload, '__cc' | 'kind'>): string {
  const payload: MediaPayload = { __cc: 1, kind: 'media', ...media };
  return JSON.stringify(payload);
}

export function decodeMessagePayload(raw: string): MessagePayload {
  if (raw.startsWith('{')) {
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (parsed && parsed['__cc'] === 1) {
        const reply = isUuid(parsed['replyToId']) ? { replyToId: parsed['replyToId'] } : {};
        if (parsed['kind'] === 'text' && typeof parsed['text'] === 'string') {
          return { __cc: 1, kind: 'text', text: parsed['text'], ...reply };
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
            ...(viewOnce ? { viewOnce } : {}),
            ...(durationSeconds ? { durationSeconds } : {}),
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
  if (payload.kind === 'text') return payload.text;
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
