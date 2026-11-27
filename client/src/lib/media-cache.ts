/**
 * In-memory cache of decrypted media Object URLs. Decrypted bytes stay
 * strictly in browser memory and are revoked on logout / account deletion.
 */

import { decryptMediaBytes } from '@relayview/shared/crypto';
import type { MediaPayload } from '@relayview/shared/payload';
import { api } from './api.ts';

const urlCache = new Map<string, string>();
const inflight = new Map<string, Promise<string | null>>();

export async function loadDecryptedMediaUrl(payload: MediaPayload): Promise<string | null> {
  const cached = urlCache.get(payload.mediaId);
  if (cached) return cached;

  let p = inflight.get(payload.mediaId);
  if (!p) {
    p = (async () => {
      try {
        const res = await api.downloadMedia(payload.mediaId);
        if (!res.ok) return null;
        const plain = await decryptMediaBytes(res.data, payload.keyB64, payload.ivB64, payload.sha256B64);
        const blob = new Blob([plain as BlobPart], { type: payload.mimeType || 'application/octet-stream' });
        const url = URL.createObjectURL(blob);
        urlCache.set(payload.mediaId, url);
        return url;
      } catch {
        return null;
      } finally {
        inflight.delete(payload.mediaId);
      }
    })();
    inflight.set(payload.mediaId, p);
  }
  return p;
}

export function clearMediaCache(): void {
  for (const url of urlCache.values()) {
    URL.revokeObjectURL(url);
  }
  urlCache.clear();
  inflight.clear();
}
