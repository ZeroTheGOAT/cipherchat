/**
 * Boots the production-mode relay for the test run and hands the database
 * connection details to tests through environment variables.
 */

import { rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

declare global {
  // eslint-disable-next-line no-var
  var __RELAY_SERVER__: { stop: () => Promise<void> } | undefined;
}

export default async function globalSetup() {
  const clientDir = path.resolve(here, '..');

  // fresh production build of the client via vite's API (no shell-out)
  const { build } = await import('vite');
  await build({ root: clientDir, logLevel: 'silent' });

  const pgDir = path.resolve(clientDir, '.pg-e2e');
  await rm(pgDir, { recursive: true, force: true });

  process.env['E2E_PGPORT'] = '5533';
  process.env['E2E_PORT'] = '3099';
  process.env['E2E_PGDIR'] = pgDir;

  const { createRelayServer } = await import('../../server/src/app.ts');
  const { loadConfig } = await import('../../server/src/config.ts');
  const config = loadConfig({
    ...process.env,
    NODE_ENV: 'production',
    PORT: '3099',
    PGPORT: '5533',
    PG_DATA_DIR: pgDir,
    SWEEP_INTERVAL_SECONDS: '1',
    QUEUE_TTL_HOURS: '1',
    RATE_LIMIT_AUTH_PER_MINUTE: '100000',
    RATE_LIMIT_INVITES_PER_MINUTE: '100000',
    RATE_LIMIT_MESSAGES_PER_MINUTE: '100000',
  });
  const server = await createRelayServer(config);
  await new Promise<void>((resolve) => server.httpServer.listen(3099, 'localhost', resolve));
  globalThis.__RELAY_SERVER__ = server;
}
