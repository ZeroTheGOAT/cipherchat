import { defineConfig } from '@playwright/test';

/**
 * E2E strategy: build the client once (fast), then boot the REAL server
 * in production mode — same-origin static serving, embedded Postgres,
 * sockets — exactly what the viva deployment looks like. Tests drive two
 * isolated browser contexts as the two browser profiles.
 */
export default defineConfig({
  testDir: './tests-e2e',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  workers: 1, // shared server + database: serial execution
  retries: 0,
  reporter: [['list']],
  globalSetup: './tests-e2e/global-setup.ts',
  globalTeardown: './tests-e2e/global-teardown.ts',
  use: {
    baseURL: 'http://localhost:3099',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
});
