/**
 * Per-chat custom background images ("Custom Image" theme).
 *
 * Images are resized and compressed in the browser before saving, and stored
 * in a small dedicated IndexedDB database so they never touch the chat/key
 * stores and stay well within storage limits. Everything stays on this device.
 */

import { useSyncExternalStore, type CSSProperties } from 'react';

const DB_NAME = 'cypherchat-wallpapers';
const STORE = 'wallpapers';

export interface WallpaperRecord {
  id: string;
  dataUrl: string;
  active: boolean;
}

const cache = new Map<string, WallpaperRecord | null>();
const listeners = new Set<() => void>();
let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function request<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (d) =>
      new Promise<T>((resolve, reject) => {
        const tx = d.transaction(STORE, mode);
        const req = run(tx.objectStore(STORE));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      }),
  );
}

function emit() {
  for (const l of listeners) l();
}

async function load(id: string): Promise<void> {
  if (cache.has(id)) return;
  try {
    const rec = (await request<WallpaperRecord | undefined>('readonly', (s) => s.get(id))) ?? null;
    if (!cache.has(id)) cache.set(id, rec);
  } catch {
    cache.set(id, null);
  }
  emit();
}

async function save(rec: WallpaperRecord): Promise<void> {
  cache.set(rec.id, rec);
  emit();
  try {
    await request('readwrite', (s) => s.put(rec));
  } catch {
    // Keep the in-memory copy for this session if storage is unavailable.
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Live wallpaper record for a chat (null when none is saved). */
export function useChatWallpaper(id: string): WallpaperRecord | null {
  return useSyncExternalStore(subscribe, () => {
    if (!cache.has(id)) {
      void load(id);
      return null;
    }
    return cache.get(id) ?? null;
  });
}

export async function setChatWallpaperImage(id: string, dataUrl: string): Promise<void> {
  await save({ id, dataUrl, active: true });
}

export async function setChatWallpaperActive(id: string, active: boolean): Promise<void> {
  await load(id);
  const rec = cache.get(id);
  if (rec && rec.active !== active) await save({ ...rec, active });
}

export async function removeChatWallpaper(id: string): Promise<void> {
  cache.set(id, null);
  emit();
  try {
    await request('readwrite', (s) => s.delete(id));
  } catch {
    // ignore
  }
}

/** Resize/compress an image file to a lightweight JPEG data URL (max 1280px). */
export async function compressWallpaper(file: File, maxSize = 1280, quality = 0.8): Promise<string> {
  if (!file.type.startsWith('image/')) throw new Error('Please choose an image file.');
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(1, maxSize / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const h = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not process this image.');
    ctx.fillStyle = '#1b1b1b';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    return canvas.toDataURL('image/jpeg', quality);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Background style for an active custom wallpaper, with a readability scrim. */
export function wallpaperStyle(dataUrl: string): CSSProperties {
  const scrim = 'light-dark(rgba(241, 241, 241, 0.55), rgba(20, 20, 20, 0.6))';
  return {
    backgroundImage: `linear-gradient(${scrim}, ${scrim}), url("${dataUrl}")`,
    backgroundSize: 'cover',
    backgroundPosition: 'center',
    backgroundRepeat: 'no-repeat',
  };
}
