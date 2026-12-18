/**
 * Mobile viewport checks: single-pane navigation, back button, composer usability.
 */

import { test, expect, devices, type Locator, type Page } from '@playwright/test';
import {
  createAndAcceptInvite,
  openChat,
  sendMessage,
  uniqueName,
  verifyPair,
  type Profile,
  dismissSecurityKeys,
  revealMessageStatus,
} from './helpers.ts';

test.describe.configure({ mode: 'serial' });

const mobile = devices['Pixel 7'];
let alice: Profile;
let bob: Profile;

async function swipe(page: Page, target: Locator, dx: number, dy: number) {
  const box = await target.boundingBox();
  if (!box) throw new Error('Swipe target is not visible');
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    for (let step = 1; step <= 8; step++) {
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove', touchPoints: [{ x: x + dx * step / 8, y: y + dy * step / 8 }],
      });
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } finally {
    await cdp.detach();
  }
}

test('mobile chat scrolls with the composer blurred, follows sends, and supports both swipes', async ({ browser }) => {
  const ctxA = await browser.newContext({ ...mobile });
  const ctxB = await browser.newContext({ ...mobile });
  try {
    alice = { context: ctxA, page: await ctxA.newPage(), username: uniqueName('mali') };
    bob = { context: ctxB, page: await ctxB.newPage(), username: uniqueName('mbob') };

    for (const p of [alice, bob]) {
      await p.page.goto('/signup');
      await p.page.getByLabel('Username').fill(p.username);
      await p.page.getByRole('textbox', { name: /^Password/ }).fill('password-123');
      await p.page.getByRole('button', { name: 'Create Account' }).click();
      await dismissSecurityKeys(p.page);
      await expect(p.page.getByRole('button', { name: 'Chat actions' })).toBeVisible({ timeout: 15_000 });
    }

    await createAndAcceptInvite(alice, bob);
    await verifyPair(alice, bob);

    await openChat(alice, bob.username);
    await bob.page.goto('/');
    await expect(alice.page.getByRole('button', { name: /back/i })).toBeVisible();

    const text = `mobile-${Date.now()}`;
    const history = alice.page.getByTestId('message-scroll');
    const composer = alice.page.getByRole('textbox', { name: 'Message input' });
    for (let index = 0; index < 26; index++) {
      const historyText = `Earlier message ${index}`;
      await sendMessage(alice.page, historyText);
      await expect(history.getByText(historyText, { exact: true })).toBeVisible();
    }

    const distanceFromBottom = () => history.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop);
    await expect.poll(distanceFromBottom).toBeLessThanOrEqual(1);
    await composer.evaluate((el) => el.blur());
    await swipe(alice.page, history, 0, 180);
    await expect.poll(distanceFromBottom).toBeGreaterThan(80);
    await expect(alice.page.getByRole('group', { name: 'Replying to message' })).toHaveCount(0);

    await sendMessage(alice.page, text);
    const sent = history.getByRole('article').filter({ hasText: text });
    await expect(await revealMessageStatus(alice.page, text)).toHaveText(/Sent|Delivered/);
    await revealMessageStatus(alice.page, text, true); // hide the status again
    await alice.page.mouse.move(0, 0); // leave the message so the desktop-style hover actions hide
    await expect.poll(distanceFromBottom).toBeLessThanOrEqual(1);
    const messageBox = await sent.boundingBox();
    const composerBox = await composer.boundingBox();
    expect(messageBox!.y + messageBox!.height).toBeLessThan(composerBox!.y);

    // Simulate the keyboard shrinking the visual viewport independently of the page.
    const keyboardTop = await alice.page.evaluate(() => {
      const viewport = window.visualViewport!;
      const height = viewport.height - 250;
      Object.defineProperty(viewport, 'height', { configurable: true, value: height });
      viewport.dispatchEvent(new Event('resize'));
      return height;
    });
    await expect.poll(async () => {
      const box = await composer.boundingBox();
      return box ? box.y + box.height : Infinity;
    }).toBeLessThan(keyboardTop);
    await expect.poll(distanceFromBottom).toBeLessThanOrEqual(1);
    await alice.page.evaluate(() => {
      const viewport = window.visualViewport!;
      Reflect.deleteProperty(viewport, 'height');
      viewport.dispatchEvent(new Event('resize'));
    });

    await openChat(bob, alice.username);
    const incoming = bob.page.getByTestId('message-scroll').getByText(text, { exact: true });
    await expect(incoming).toBeInViewport();
    await expect(bob.page.getByRole('button', { name: 'Reply', exact: true })).toHaveCount(0);
    await expect(alice.page.getByRole('button', { name: 'Reply', exact: true })).toHaveCount(0);
    await expect(sent.getByRole('status', { name: 'Message status' })).toHaveCount(0);
    const status = sent.getByRole('status', { name: 'Message status' });
    const bubble = sent.getByText(text, { exact: true });
    await expect(status).toHaveCount(0);
    await revealMessageStatus(alice.page, text);
    await expect(status).toContainText(/Read.*(ago|now)/i);
    const revealedStatus = (await status.boundingBox())!;
    const movedBubble = (await bubble.boundingBox())!;
    expect(revealedStatus.x).toBeGreaterThanOrEqual(movedBubble.x + movedBubble.width - 1);
    expect(revealedStatus.y).toBeLessThan(movedBubble.y + movedBubble.height);

    await swipe(bob.page, incoming, 80, 0);
    await expect(bob.page.getByRole('group', { name: 'Replying to message' })).toContainText(text);
    const reply = 'Reply from mobile';
    await sendMessage(bob.page, reply);
    await expect(history.getByRole('article').filter({ hasText: reply })).toContainText(text);

    const longText = 'This message is long enough to wrap across several lines in the phone layout. The time should stay at the end of the bubble.';
    await sendMessage(bob.page, longText);
    const wrapped = history.getByRole('article').filter({ hasText: longText });
    // The bubble timestamp is a supporting <span> inside the paragraph.
    const stamp = wrapped.locator('p > span').filter({ hasText: /^\d{1,2}:\d{2}\s?[AP]M$/ });
    await expect(stamp).toBeVisible();
    const timeAtEnd = await stamp.evaluate((element) => {
      const paragraph = element.closest('p')!;
      return Math.abs(paragraph.getBoundingClientRect().right - element.getBoundingClientRect().right) < 1;
    });
    expect(timeAtEnd).toBe(true);

    await alice.page.getByRole('button', { name: /back/i }).click();
    await expect(alice.page.getByRole('button', { name: 'Chat actions' })).toBeVisible();
  } finally {
    await ctxA.close().catch(() => {});
    await ctxB.close().catch(() => {});
  }
});
