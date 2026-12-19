/**
 * Time-locked messages must stay in chronological order (by when they were
 * sent), not stick to the bottom of the chat after newer messages arrive.
 */

import { test, expect, type Page } from '@playwright/test';
import { createAndAcceptInvite, openChat, sendMessage, signupProfile, testDb, uniqueName, verifyPair } from './helpers.ts';

/** Transcript labels in visual (DOM) order, read from the rendered text. */
async function transcriptOrder(page: Page, labels: string[]): Promise<string[]> {
  const scroll = page.getByTestId('message-scroll');
  await expect(scroll.getByText('Time-Locked Message', { exact: true })).toHaveCount(1, { timeout: 15_000 });
  const text = await scroll.innerText();
  return labels
    .map((l) => ({ l, i: text.indexOf(l) }))
    .filter((x) => x.i >= 0)
    .sort((a, b) => a.i - b.i)
    .map((x) => x.l);
}

async function sendTimeLocked(page: Page, text: string): Promise<void> {
  await page.getByRole('button', { name: 'Message options' }).click();
  await page.getByText('Time-locked message', { exact: true }).click();
  const dialog = page.locator('dialog[open]');
  await dialog.getByLabel('Message').fill(text);
  await dialog.getByRole('button', { name: 'Schedule' }).click();
  await expect(dialog).toBeHidden({ timeout: 10_000 });
  await expect(page.getByTestId('message-scroll').getByText('Time-Locked Message', { exact: true })).toHaveCount(1, { timeout: 10_000 });
}

test('time-locked message keeps its chronological place when newer messages are sent', async ({ browser }) => {
  const alice = await signupProfile(browser, uniqueName('tla'));
  const bob = await signupProfile(browser, uniqueName('tlb'));
  const stamp = Date.now();
  const before = 'before-lock-' + stamp;
  const locked = 'secret-locked-' + stamp;
  const after1 = 'after-lock-one-' + stamp;
  const after2 = 'after-lock-two-' + stamp;
  const reply = 'bob-reply-' + stamp;
  const labels = [before, 'Time-Locked Message', after1, after2, reply];

  try {
    await createAndAcceptInvite(alice, bob);
    await verifyPair(alice, bob);
    await openChat(alice, bob.username);
    await openChat(bob, alice.username);

    await sendMessage(alice.page, before);
    await expect(bob.page.getByTestId('message-scroll').getByText(before)).toBeVisible({ timeout: 15_000 });

    await sendTimeLocked(alice.page, locked);
    await expect(bob.page.getByTestId('message-scroll').getByText('Time-Locked Message', { exact: true })).toHaveCount(1, { timeout: 15_000 });

    await sendMessage(alice.page, after1);
    await sendMessage(alice.page, after2);
    await expect(bob.page.getByTestId('message-scroll').getByText(after2)).toBeVisible({ timeout: 15_000 });
    await sendMessage(bob.page, reply);
    await expect(alice.page.getByTestId('message-scroll').getByText(reply)).toBeVisible({ timeout: 15_000 });

    // Sender and recipient both see the time-locked card between "before" and the newer messages.
    await expect.poll(() => transcriptOrder(alice.page, labels)).toEqual(labels);
    await expect.poll(() => transcriptOrder(bob.page, labels)).toEqual(labels);

    // Order survives a reload (records re-fetched from the server).
    await alice.page.reload();
    await bob.page.reload();
    await expect.poll(() => transcriptOrder(alice.page, labels)).toEqual(labels);
    await expect.poll(() => transcriptOrder(bob.page, labels)).toEqual(labels);

    // Search still jumps to a regular message sent after the time-locked one.
    await alice.page.getByRole('button', { name: 'Chat options' }).click();
    await alice.page.getByRole('menuitem', { name: 'Search messages' }).click();
    await alice.page.getByLabel('Search messages').fill(after1);
    await expect(alice.page.locator('[data-message-id]').filter({ hasText: after1 })).toBeVisible();

    // Unlock the message in the database; it must stay in place and not duplicate.
    const db = testDb();
    await db.connect();
    try {
      await db.query("UPDATE timelocked_messages SET unlock_at = now() - interval '1 second'");
    } finally {
      await db.end();
    }
    await bob.page.reload();
    const openBtn = bob.page.getByRole('button', { name: 'Open message' });
    await expect(openBtn).toBeVisible({ timeout: 15_000 });
    await openBtn.click();
    await expect(bob.page.getByTestId('message-scroll').getByText(locked, { exact: true })).toBeVisible({ timeout: 10_000 });
    await expect(bob.page.getByTestId('message-scroll').getByText('Time-Locked Message', { exact: true })).toHaveCount(1);
    await expect.poll(() => transcriptOrder(bob.page, labels)).toEqual(labels);

    await alice.page.reload();
    await expect(alice.page.getByTestId('message-scroll').getByText('Time-Locked Message', { exact: true })).toHaveCount(1, { timeout: 10_000 });
    await expect.poll(() => transcriptOrder(alice.page, labels)).toEqual(labels);
  } finally {
    await alice.context.close();
    await bob.context.close();
  }
});
