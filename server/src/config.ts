import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** server package root — config.ts lives in src/ */
const serverRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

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
}

function num(env: string | undefined, fallback: number): number {
  if (!env) return fallback;
  const n = Number(env);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return n;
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
  };
}
