/**
 * Structured message payload encoded inside the AES-GCM encrypted plaintext.
 * Backward-compatible with legacy plain UTF-8 text strings: any decrypted
 * string that is not a versioned CipherChat JSON payload decodes as plain text.
 */

export interface TextPayload {
  __cc: 1;
  kind: 'text';
  text: string;
}

export interface MediaPayload {
  __cc: 1;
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
}

export type MessagePayload = TextPayload | MediaPayload;

export type MediaCategory = 'image' | 'video' | 'audio' | 'file';

export function encodeTextPayload(text: string): string {
  const payload: TextPayload = { __cc: 1, kind: 'text', text };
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
        if (parsed['kind'] === 'text' && typeof parsed['text'] === 'string') {
          return { __cc: 1, kind: 'text', text: parsed['text'] };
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
  return payload.caption ? `${label}: ${payload.caption}` : label;
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
