import { rm } from 'node:fs/promises';

export default async function globalTeardown() {
  const server = globalThis.__RELAY_SERVER__;
  if (server) await server.stop().catch(() => {});
  if (process.env['E2E_PGDIR']) {
    await rm(process.env['E2E_PGDIR'], { recursive: true, force: true }).catch(() => {});
  }
}
