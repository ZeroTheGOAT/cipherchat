import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RtcIceServer } from '@relayview/shared/types';

/** server package root — config.ts lives in src/ */
const serverRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const DEFAULT_STUN_SERVERS: RtcIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
  { urls: 'stun:global.stun.twilio.com:3478' },
];

export interface ServerConfig {
  port: number;
  pgPort: number;
  pgDataDir: string;
  pgUser: string;
  pgPassword: string;
  /** hours a queued ciphertext is retained awaiting delivery (spec: 7 days) */
  queueTtlHours: number;
  /** hours a terminal status record is retained after clearing (spec: 7 days) */
  statusTtlHours: number;
  /** seconds between queue expiry sweeps */
  sweepIntervalSeconds: number;
  /** invite link lifetime in hours */
  inviteTtlHours: number;
  sessionTtlDays: number;
  /** comma-separated origins allowed for socket handshakes; empty = same-origin only */
  allowedOrigins: string[];
  isProduction: boolean;
  /** per-IP per-minute caps; configurable so tests can relax them */
  rateLimitAuthPerMinute: number;
  rateLimitInvitesPerMinute: number;
  rateLimitMessagesPerMinute: number;
  /** STUN + optional TURN ICE servers served to authenticated WebRTC callers */
  iceServers: RtcIceServer[];
}

function num(env: string | undefined, fallback: number): number {
  if (!env) return fallback;
  const n = Number(env);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return n;
}

function parseIceServers(env: NodeJS.ProcessEnv): RtcIceServer[] {
  const servers: RtcIceServer[] = [...DEFAULT_STUN_SERVERS];

  if (env['ICE_SERVERS_JSON']) {
    try {
      const parsed = JSON.parse(env['ICE_SERVERS_JSON']);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (item && (typeof item.urls === 'string' || Array.isArray(item.urls))) {
            servers.push({
              urls: item.urls,
              ...(typeof item.username === 'string' ? { username: item.username } : {}),
              ...(typeof item.credential === 'string' ? { credential: item.credential } : {}),
            });
          }
        }
      }
    } catch {
      // ignore malformed ICE_SERVERS_JSON and keep default STUN servers
    }
  }

  const turnUrls = (env['TURN_URLS'] ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (turnUrls.length > 0) {
    servers.push({
      urls: turnUrls.length === 1 ? turnUrls[0]! : turnUrls,
      ...(env['TURN_USERNAME'] ? { username: env['TURN_USERNAME'] } : {}),
      ...(env['TURN_CREDENTIAL'] ? { credential: env['TURN_CREDENTIAL'] } : {}),
    });
  }

  return servers;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  return {
    port: num(env['PORT'], 3001),
    pgPort: num(env['PGPORT'], 5499),
    pgDataDir: env['PG_DATA_DIR'] ?? path.join(serverRoot, '.pg-data'),
    pgUser: 'relayview',
    pgPassword: 'relayview-local-dev',
    queueTtlHours: num(env['QUEUE_TTL_HOURS'], 168),
    statusTtlHours: num(env['STATUS_TTL_HOURS'], 168),
    sweepIntervalSeconds: num(env['SWEEP_INTERVAL_SECONDS'], 30),
    inviteTtlHours: num(env['INVITE_TTL_HOURS'], 48),
    sessionTtlDays: num(env['SESSION_TTL_DAYS'], 30),
    allowedOrigins: (env['ALLOWED_ORIGINS'] ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    isProduction: env['NODE_ENV'] === 'production',
    rateLimitAuthPerMinute: num(env['RATE_LIMIT_AUTH_PER_MINUTE'], 20),
    rateLimitInvitesPerMinute: num(env['RATE_LIMIT_INVITES_PER_MINUTE'], 30),
    rateLimitMessagesPerMinute: num(env['RATE_LIMIT_MESSAGES_PER_MINUTE'], 120),
    iceServers: parseIceServers(env),
  };
}
