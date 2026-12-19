/**
 * Client-side persisted preferences (per-chat background themes, pinned chats,
 * unread counters, notification settings, and subtle alert helpers).
 */

import type { ChatThemeId, NotificationSettings } from '@relayview/shared/types';
import type { CSSProperties } from 'react';

export interface ChatThemeSpec {
  id: ChatThemeId;
  label: string;
  description: string;
  swatch: string;
  style: CSSProperties;
}

/**
 * Restrained, understated per-chat background templates matching the neutral
 * CypherChat design system — never neon or overly saturated.
 */
export const CHAT_THEMES: ChatThemeSpec[] = [
  {
    id: 'default',
    label: 'Default',
    description: 'Clean neutral surface',
    swatch: 'var(--color-background-body)',
    style: {},
  },
  {
    id: 'grid',
    label: 'Subtle Grid',
    description: 'Fine architectural lines',
    swatch: 'var(--color-background-body)',
    style: {
      backgroundColor: 'var(--color-background-body)',
      backgroundImage:
        'linear-gradient(to right, rgba(128, 128, 128, 0.1) 1px, transparent 1px), linear-gradient(to bottom, rgba(128, 128, 128, 0.1) 1px, transparent 1px)',
      backgroundSize: '24px 24px',
    },
  },
  {
    id: 'dots',
    label: 'Fine Dots',
    description: 'Quiet dotted texture',
    swatch: 'var(--color-background-body)',
    style: {
      backgroundColor: 'var(--color-background-body)',
      backgroundImage: 'radial-gradient(rgba(128, 128, 128, 0.18) 1px, transparent 1px)',
      backgroundSize: '18px 18px',
    },
  },
  {
    id: 'paper',
    label: 'Warm Paper',
    description: 'Soft warm tint',
    swatch: 'light-dark(#f2ece2, #231f1a)',
    style: {
      backgroundColor: 'light-dark(#f2ece2, #231f1a)',
    },
  },
  {
    id: 'slate',
    label: 'Slate',
    description: 'Cool muted stone',
    swatch: 'light-dark(#e9edf2, #1c2026)',
    style: {
      backgroundColor: 'light-dark(#e9edf2, #1c2026)',
    },
  },
  {
    id: 'sage',
    label: 'Muted Sage',
    description: 'Calm botanical tint',
    swatch: 'light-dark(#e9efe9, #1b221d)',
    style: {
      backgroundColor: 'light-dark(#e9efe9, #1b221d)',
    },
  },
];

export function getChatThemeSpec(id: ChatThemeId | undefined): ChatThemeSpec {
  return CHAT_THEMES.find((t) => t.id === id) ?? CHAT_THEMES[0]!;
}

const KEY_THEMES = 'cc_chat_themes_v1';
const KEY_PINNED = 'cc_pinned_chats_v1';
const KEY_HIDDEN = 'cc_hidden_chats_v1';
const KEY_UNREAD = 'cc_unread_counts_v1';
const KEY_NOTIFS = 'cc_notification_settings_v1';

export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  soundEnabled: true,
  desktopEnabled: false,
  showPreview: true,
  timeLockAlerts: true,
};

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore storage quota / private mode errors
  }
}

export function loadChatThemes(): Record<string, ChatThemeId> {
  return readJson<Record<string, ChatThemeId>>(KEY_THEMES, {});
}

export function saveChatThemes(themes: Record<string, ChatThemeId>): void {
  writeJson(KEY_THEMES, themes);
}

export function loadPinnedChats(): string[] {
  return readJson<string[]>(KEY_PINNED, []);
}

export function savePinnedChats(pinned: string[]): void {
  writeJson(KEY_PINNED, pinned);
}

export function loadHiddenChats(): string[] {
  const v = readJson<unknown>(KEY_HIDDEN, []);
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

export function saveHiddenChats(hidden: string[]): void {
  writeJson(KEY_HIDDEN, hidden);
}

export function loadUnreadCounts(): Record<string, number> {
  return readJson<Record<string, number>>(KEY_UNREAD, {});
}

export function saveUnreadCounts(counts: Record<string, number>): void {
  writeJson(KEY_UNREAD, counts);
}

export function loadNotificationSettings(): NotificationSettings {
  return {
    ...DEFAULT_NOTIFICATION_SETTINGS,
    ...readJson<Partial<NotificationSettings>>(KEY_NOTIFS, {}),
  };
}

export function saveNotificationSettings(settings: NotificationSettings): void {
  writeJson(KEY_NOTIFS, settings);
}

/** Play a subtle, restrained notification tone using Web Audio API. */
export function playNotificationTone(): void {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(587.33, ctx.currentTime); // D5
    osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.08);
    gain.gain.setValueAtTime(0.0001, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.06, ctx.currentTime + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.16);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.18);
    setTimeout(() => {
      void ctx.close().catch(() => {});
    }, 300);
  } catch {
    // ignore audio autoplay restrictions
  }
}

export function showDesktopNotification(title: string, body: string): void {
  try {
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    new Notification(title, { body });
  } catch {
    // ignore
  }
}
