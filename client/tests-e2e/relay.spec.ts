/**
 * End-to-end CipherChat core verification: two isolated browser profiles,
 * offline queueing with ciphertext-only DB boundary, live delivery, read
 * receipts, queue expiry, and key-change suspension.
 */

import { test, expect } from '@playwright/test';
import {
  createAndAcceptInvite,
  revealMessageStatus,
  readSafetyCode,
  openChat,
  sendMessage,
  signupProfile,
  testDb,
  uniqueName,
  verifyPair,
  type Profile,
} from './helpers.ts';

test.describe.configure({ mode: 'serial' });

let alice: Profile;
let bob: Profile;
const PHRASE = `offline-relay-message-${Date.now()}`;

test.beforeAll(async ({ browser }) => {
  alice = await signupProfile(browser, uniqueName('alice'));
  bob = await signupProfile(browser, uniqueName('bob'));
});

test.afterAll(async () => {
  await alice?.context.close();
  await bob?.context.close();
});

test('invite flow links the two profiles', async () => {
  await createAndAcceptInvite(alice, bob);
});

test('mutual verification shows identical safety codes', async () => {
  await verifyPair(alice, bob);
});

test('offline message queues as ciphertext only in PostgreSQL', async () => {
  await bob.page.close();

  await openChat(alice, bob.username);
  await sendMessage(alice.page, PHRASE);

  await expect(alice.page.locator('[data-sender]').getByText(PHRASE)).toBeVisible();
  await expect(await revealMessageStatus(alice.page, PHRASE)).toHaveText('Sent');

  // database holds ciphertext only, NEVER plaintext
  const db = testDb();
  await db.connect();
  try {
    const plain = await db.query(
      `SELECT count(*)::int AS n FROM queue_messages WHERE envelope::text ILIKE '%' || $1 || '%'`,
      [PHRASE],
    );
    expect(plain.rows[0].n).toBe(0);
    const cipher = await db.query(`SELECT count(*)::int AS n FROM queue_messages`);
    expect(cipher.rows[0].n).toBeGreaterThan(0);
  } finally {
    await db.end();
  }
});

test('recipient catch-up: decrypts offline message, acks & clears queue, sends read receipt', async () => {
  bob.page = await bob.context.newPage();
  await bob.page.goto('/');
  await openChat(bob, alice.username);

  await expect(bob.page.locator('[data-sender]').getByText(PHRASE)).toBeVisible({ timeout: 15_000 });

  // Alice sees the read tick after Bob opens the chat.
  await expect(await revealMessageStatus(alice.page, PHRASE)).toContainText('Read');

  const db = testDb();
  await db.connect();
  try {
    const status = await db.query(`SELECT state FROM message_status ORDER BY cleared_at DESC LIMIT 1`);
    expect(status.rows[0]?.state).toBe('delivered');
  } finally {
    await db.end();
  }
});

test('refreshing the recipient profile still shows the local copy', async () => {
  await bob.page.reload();
  await openChat(bob, alice.username);
  await expect(bob.page.locator('[data-sender]').getByText(PHRASE)).toBeVisible({ timeout: 10_000 });
});

test('live delivery: online recipient receives in real time', async () => {
  const LIVE = `live-${Date.now()}`;
  await openChat(alice, bob.username);
  await sendMessage(alice.page, LIVE);
  await expect(bob.page.locator('[data-sender]').getByText(LIVE)).toBeVisible({ timeout: 10_000 });
  await expect(await revealMessageStatus(alice.page, LIVE)).toContainText('Read');
});

test('expiry: overdue offline message expires and is never delivered', async () => {
  const EXPIRING = `expiring-${Date.now()}`;
  await bob.page.close();
  await sendMessage(alice.page, EXPIRING);

  let messageId: string | undefined;
  await expect
    .poll(
      async () => {
        const dbq = testDb();
        await dbq.connect();
        try {
          const ids = await dbq.query(`SELECT message_id FROM queue_messages ORDER BY accepted_at DESC LIMIT 1`);
          messageId = ids.rows[0]?.message_id;
          return messageId;
        } finally {
          await dbq.end();
        }
      },
      { timeout: 10_000 },
    )
    .toBeTruthy();

  const db = testDb();
  await db.connect();
  try {
    await db.query(`UPDATE queue_messages SET expires_at = now() - interval '1 minute' WHERE message_id = $1`, [
      messageId,
    ]);
  } finally {
    await db.end();
  }

  await expect
    .poll(
      async () => {
        const db2 = testDb();
        await db2.connect();
        try {
          const r = await db2.query(`SELECT state FROM message_status WHERE message_id = $1`, [messageId]);
          return r.rows[0]?.state;
        } finally {
          await db2.end();
        }
      },
      { timeout: 10_000 },
    )
    .toBe('expired');

  bob.page = await bob.context.newPage();
  await bob.page.goto('/');
  await openChat(bob, alice.username);
  await bob.page.waitForTimeout(2000);
  await expect(bob.page.getByText(EXPIRING)).not.toBeVisible();
});

test('key change suspends sending until re-verification', async () => {
  const context2 = await alice.context.browser()!.newContext();
  const page2 = await context2.newPage();
  await page2.goto('/login');
  await page2.getByLabel('Username').fill(bob.username);
  await page2.getByRole('textbox', { name: /^Password/ }).fill('password-123');
  await page2.getByRole('button', { name: 'Sign in' }).click();

  await expect(page2.getByText('This browser has no keys')).toBeVisible({ timeout: 15_000 });
  await page2.getByRole('button', { name: 'Use this browser anyway' }).click();
  await page2.getByRole('button', { name: /generate new keys/i }).click();
  await expect(page2.getByRole('button', { name: 'Chat actions' })).toBeVisible({ timeout: 15_000 });

  await openChat(alice, bob.username);
  // Key change suspends sending: the composer is replaced by the verify prompt.
  await expect(alice.page.getByRole('button', { name: 'Verify contact to start messaging' })).toBeVisible({ timeout: 10_000 });
  await expect(alice.page.getByRole('textbox', { name: 'Message input' })).toHaveCount(0);

  await alice.page.getByRole('button', { name: 'Verify contact to start messaging' }).click();
  await expect(alice.page.locator('dialog[open]').getByText('Security code changed')).toBeVisible();
  const newCode = await readSafetyCode(alice.page);
  expect(newCode).toMatch(/^(\d{5} ){5}\d{5}$/);
  await alice.page.locator('dialog[open]').getByRole('button', { name: 'Verify again' }).click();
  await expect(alice.page.getByRole('textbox', { name: 'Message input' })).toBeVisible({ timeout: 10_000 });

  await context2.close();
});
