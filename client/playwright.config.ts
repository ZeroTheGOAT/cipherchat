import { defineConfig } from '@playwright/test';

/**
 * Build the client once and start the relay in production mode with
 * same-origin static files, embedded PostgreSQL, and Socket.IO. Tests use
 * isolated browser contexts for separate accounts.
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
