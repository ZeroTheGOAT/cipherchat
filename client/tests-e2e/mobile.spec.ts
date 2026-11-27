/**
 * Mobile viewport checks: single-pane navigation, back button, composer usability.
 */

import { test, expect, devices } from '@playwright/test';
import {
  createAndAcceptInvite,
  openChat,
  sendMessage,
  uniqueName,
  verifyPair,
  type Profile,
} from './helpers.ts';

test.describe.configure({ mode: 'serial' });

const mobile = devices['Pixel 7'];
let alice: Profile;
let bob: Profile;

test('mobile layout: list/chat navigation and encrypted send', async ({ browser }) => {
  const ctxA = await browser.newContext({ ...mobile });
  const ctxB = await browser.newContext({ ...mobile });
  try {
    alice = { context: ctxA, page: await ctxA.newPage(), username: uniqueName('mali') };
    bob = { context: ctxB, page: await ctxB.newPage(), username: uniqueName('mbob') };

    for (const p of [alice, bob]) {
      await p.page.goto('/signup');
      await p.page.getByLabel('Username').fill(p.username);
      await p.page.getByLabel('Password').fill('password-123');
      await p.page.getByRole('button', { name: 'Create account' }).click();
      await expect(p.page.getByRole('button', { name: 'Invite', exact: true })).toBeVisible({ timeout: 15_000 });
    }

    await createAndAcceptInvite(alice, bob);
    await verifyPair(alice, bob);

    await openChat(alice, bob.username);
    await expect(alice.page.getByRole('button', { name: /back/i })).toBeVisible();

    const text = `mobile-${Date.now()}`;
    await sendMessage(alice.page, text);
    await openChat(bob, alice.username);
    await expect(bob.page.locator('[data-sender]').getByText(text)).toBeVisible({ timeout: 15_000 });

    await alice.page.getByRole('button', { name: /back/i }).click();
    await expect(alice.page.getByRole('button', { name: 'Invite', exact: true })).toBeVisible();
  } finally {
    await ctxA.close().catch(() => {});
    await ctxB.close().catch(() => {});
  }
});
