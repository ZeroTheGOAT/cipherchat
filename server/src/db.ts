/**
 * Database lifecycle: embedded PostgreSQL for zero-install development,
 * plus an idempotent migration runner. The application talks standard
 * PostgreSQL protocol, so any production Postgres 15+ can be used by
 * pointing PGHOST/PGPORT-style config at it instead.
 */

import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';
import { readdir, readFile, rm } from 'node:fs/promises';
import { execSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ServerConfig } from './config.ts';

const here = path.dirname(fileURLToPath(import.meta.url));

/** Best-effort image-name check: is this pid really a postgres process? */
function looksLikePostgres(pid: number): boolean {
  try {
    const out =
      process.platform === 'win32'
        ? execSync(`tasklist /FI "PID eq ${pid}" /NH`, { encoding: 'utf8' })
        : execSync(`ps -p ${pid} -o comm=`, { encoding: 'utf8' });
    return out.toLowerCase().includes('postgres');
  } catch {
    return false;
  }
}

/**
 * Unclean shutdowns (the norm on Windows) leave postmaster.pid behind.
 * Postgres refuses to start when the file exists and its pid is alive —
 * including when the pid was recycled by an unrelated process, in which
 * case the boot hangs or dies opaquely. The file is stale when nothing
 * answers connections (checked by the caller) and the recorded pid is
 * either dead or not a postgres process at all.
 */
async function removeStalePidFile(dataDir: string): Promise<void> {
  const pidFile = path.resolve(dataDir, 'postmaster.pid');
  if (!existsSync(pidFile)) return;
  try {
    const firstLine = (await readFile(pidFile, 'utf8')).split('\n')[0]?.trim() ?? '';
    const pid = Number(firstLine);
    if (!Number.isInteger(pid) || pid <= 0) return;
    let alive = true;
    try {
      process.kill(pid, 0); // probe only — no signal sent
    } catch {
      alive = false;
    }
    if (!alive || !looksLikePostgres(pid)) await rm(pidFile, { force: true });
  } catch {
    // best effort — postgres startup errors surface on their own
  }
}

export interface Database {
  pool: pg.Pool;
  stop: () => Promise<void>;
}

async function canConnect(config: ServerConfig): Promise<boolean> {
  const client = new pg.Client({
    host: 'localhost',
    port: config.pgPort,
    user: config.pgUser,
    password: config.pgPassword,
    database: 'postgres',
    connectionTimeoutMillis: 1500,
  });
  try {
    await client.connect();
    await client.query('SELECT 1');
    await client.end();
    return true;
  } catch {
    return false;
  }
}

export async function startDatabase(config: ServerConfig): Promise<Database> {
  let embedded: EmbeddedPostgres | null = null;

  if (!(await canConnect(config))) {
    await removeStalePidFile(config.pgDataDir);
    embedded = new EmbeddedPostgres({
      databaseDir: path.resolve(config.pgDataDir),
      user: config.pgUser,
      password: config.pgPassword,
      port: config.pgPort,
      persistent: true,
    });
    if (!existsSync(path.resolve(config.pgDataDir, 'PG_VERSION'))) {
      await embedded.initialise();
    }
    await embedded.start();
  }

  const pool = new pg.Pool({
    host: 'localhost',
    port: config.pgPort,
    user: config.pgUser,
    password: config.pgPassword,
    database: 'postgres',
    max: 10,
  });

  await runMigrations(pool);

  return {
    pool,
    stop: async () => {
      await pool.end();
      if (embedded) {
        try {
          await embedded.stop();
        } catch {
          // shutdown best-effort; Windows process teardown can race
        }
      }
    },
  };
}

async function runMigrations(pool: pg.Pool): Promise<void> {
  // schema_migrations may not exist yet; bootstrap check
  const { rows } = await pool.query<{ exists: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'schema_migrations') AS exists`,
  );
  const applied = new Set<string>();
  if (rows[0]?.exists) {
    const res = await pool.query<{ id: string }>('SELECT id FROM schema_migrations');
    for (const r of res.rows) applied.add(r.id);
  }

  const dir = path.join(here, 'migrations');
  const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    const id = file.replace(/\.sql$/, '');
    if (applied.has(id)) continue;
    const sql = await readFile(path.join(dir, file), 'utf8');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (id) VALUES ($1) ON CONFLICT DO NOTHING', [id]);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw new Error(`migration ${id} failed: ${(err as Error).message}`);
    } finally {
      client.release();
    }
  }
}

/** Convenience: run a function inside a transaction. */
export async function inTransaction<T>(
  pool: pg.Pool,
  fn: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // connection-level failure; nothing further to do
    }
    throw err;
  } finally {
    client.release();
  }
}
