/**
 * In-memory cache of decrypted media Object URLs. Decrypted bytes stay
 * strictly in browser memory and are revoked on logout / account deletion.
 */

import { decryptMediaBytes } from '@relayview/shared/crypto';
import { mediaCategory, type MediaPayload } from '@relayview/shared/payload';
import { api } from './api.ts';

export const WAVEFORM_BARS = 28;

export interface AudioSummary {
  durationSeconds: number;
  waveform: number[];
}

interface DecryptedMedia {
  url: string;
  audio?: Promise<AudioSummary | undefined>;
}

const mediaCache = new Map<string, DecryptedMedia>();
let inflight = new Map<string, Promise<DecryptedMedia | null>>();

async function decryptMediaBlob(payload: MediaPayload, ciphertext: Uint8Array): Promise<Blob> {
  const plain = await decryptMediaBytes(ciphertext, payload.keyB64, payload.ivB64, payload.sha256B64);
  return new Blob([plain as BlobPart], { type: payload.mimeType || 'application/octet-stream' });
}

export async function decryptMediaUrl(payload: MediaPayload, ciphertext: Uint8Array): Promise<string> {
  return URL.createObjectURL(await decryptMediaBlob(payload, ciphertext));
}

async function summarizeAudio(blob: Blob): Promise<AudioSummary | undefined> {
  try {
    const context = new OfflineAudioContext(1, 1, 8000);
    const buffer = await context.decodeAudioData(await blob.arrayBuffer());
    const peaks = Array<number>(WAVEFORM_BARS).fill(0);
    for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
      const samples = buffer.getChannelData(channel);
      for (let bar = 0; bar < peaks.length; bar++) {
        const start = Math.floor(bar * samples.length / peaks.length);
        const end = Math.floor((bar + 1) * samples.length / peaks.length);
        let peak = peaks[bar]!;
        for (let index = start; index < end; index++) {
          peak = Math.max(peak, Math.abs(samples[index]!));
        }
        peaks[bar] = peak;
      }
    }
    const maxPeak = Math.max(0.05, ...peaks);
    return { durationSeconds: buffer.duration, waveform: peaks.map((peak) => Math.sqrt(peak / maxPeak)) };
  } catch {
    // Some browser decoders only support playback through the audio element.
    return undefined;
  }
}

export async function loadDecryptedMedia(payload: MediaPayload): Promise<DecryptedMedia | null> {
  const cached = mediaCache.get(payload.mediaId);
  if (cached) return cached;

  const requests = inflight;
  let p = requests.get(payload.mediaId);
  if (!p) {
    p = (async () => {
      try {
        const res = await api.downloadMedia(payload.mediaId);
        if (!res.ok) return null;
        const blob = await decryptMediaBlob(payload, res.data);
        if (requests !== inflight) return null;
        const media = {
          url: URL.createObjectURL(blob),
          audio: mediaCategory(payload.mimeType) === 'audio' ? summarizeAudio(blob) : undefined,
        };
        mediaCache.set(payload.mediaId, media);
        return media;
      } catch {
        return null;
      } finally {
        requests.delete(payload.mediaId);
      }
    })();
    requests.set(payload.mediaId, p);
  }
  return p;
}

export function clearMediaCache(): void {
  for (const { url } of mediaCache.values()) {
    URL.revokeObjectURL(url);
  }
  mediaCache.clear();
  inflight = new Map();
}
