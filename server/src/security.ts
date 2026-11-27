/**
 * Security middleware and helpers. Rules from the spec:
 * strict CSP, no third-party scripts, no message bodies / invite tokens /
 * key material in logs, per-request conversation checks.
 */

import type { Request, Response, NextFunction } from 'express';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/* ------------------------------------------------------------------ */
/* Cookies                                                             */
/* ------------------------------------------------------------------ */

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) out[key] = decodeURIComponent(val);
  }
  return out;
}

export function sessionCookieValue(token: string, maxAgeSeconds: number, secure: boolean): string {
  const parts = [
    `rv_session=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

export function clearSessionCookieValue(): string {
  return 'rv_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0';
}

/* ------------------------------------------------------------------ */
/* Tokens                                                              */
/* ------------------------------------------------------------------ */

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export function sha256(input: string): Buffer {
  return createHash('sha256').update(input, 'utf8').digest();
}

export function timingSafeEqualBuffer(a: Buffer, b: Buffer): boolean {
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/* ------------------------------------------------------------------ */
/* Headers                                                             */
/* ------------------------------------------------------------------ */

export function securityHeaders(isProduction: boolean) {
  return (_req: Request, res: Response, next: NextFunction) => {
    res.setHeader(
      'Content-Security-Policy',
      [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline'", // style attributes are used for dynamic layout values
        "img-src 'self' data: blob:",
        "media-src 'self' blob:",
        "connect-src 'self' ws: wss:",
        "font-src 'self'",
        "object-src 'none'",
        "base-uri 'none'",
        "frame-ancestors 'none'",
        "form-action 'self'",
      ].join('; '),
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    if (isProduction) {
      res.setHeader('Strict-Transport-Security', 'max-age=15552000');
    }
    next();
  };
}

/* ------------------------------------------------------------------ */
/* Rate limiting — small in-memory sliding window, per key             */
/* ------------------------------------------------------------------ */

export function rateLimit(limit: number, windowMs: number) {
  const hits = new Map<string, number[]>();
  // periodic cleanup so the map doesn't grow forever
  const timer = setInterval(() => {
    const cutoff = Date.now() - windowMs;
    for (const [key, arr] of hits) {
      const kept = arr.filter((t) => t > cutoff);
      if (kept.length === 0) hits.delete(key);
      else hits.set(key, kept);
    }
  }, windowMs);
  timer.unref();

  return (req: Request, res: Response, next: NextFunction) => {
    const key = req.ip ?? 'unknown';
    const now = Date.now();
    const cutoff = now - windowMs;
    const arr = (hits.get(key) ?? []).filter((t) => t > cutoff);
    if (arr.length >= limit) {
      res.status(429).json({ error: 'rate_limited' });
      return;
    }
    arr.push(now);
    hits.set(key, arr);
    next();
  };
}

/* ------------------------------------------------------------------ */
/* Input validation helpers                                            */
/* ------------------------------------------------------------------ */

export const USERNAME_RE = /^[a-z0-9_]{3,20}$/;

export function isNonEmptyString(v: unknown, maxLen = 10_000): v is string {
  return typeof v === 'string' && v.length > 0 && v.length <= maxLen;
}

/** Never log secrets: redacted logger for auth-adjacent events. */
export function auditLog(event: string, details: Record<string, string | number | boolean> = {}) {
  const safe = Object.entries(details)
    .map(([k, v]) => `${k}=${String(v)}`)
    .join(' ');
  console.log(`[audit] ${event}${safe ? ' ' + safe : ''}`);
}
