/**
 * Shared E2E helpers: two-browser-profile flows for signup, invites,
 * and mutual safety-code verification.
 */

import { expect, type Browser, type BrowserContext, type BrowserContextOptions, type FilePayload, type Page } from '@playwright/test';
import pg from 'pg';

export interface Profile {
  context: BrowserContext;
  page: Page;
  username: string;
}

let counter = 0;
export function uniqueName(prefix: string): string {
  return `${prefix}${++counter}_${Math.floor(Math.random() * 1000)}`;
}

export async function signupProfile(browser: Browser, username: string, options?: BrowserContextOptions): Promise<Profile> {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  await page.goto('/signup');
  await page.getByLabel('Username').fill(username);
  await page.getByRole('textbox', { name: /^Password/ }).fill('password-123');
  await page.getByRole('button', { name: 'Create Account' }).click();
  await dismissSecurityKeys(page);
  await expect(page.getByRole('button', { name: 'Chat actions' })).toBeVisible({ timeout: 15_000 });
  return { context, page, username };
}

/** Sign-up shows the one-time security keys dialog; confirm and continue. */
export async function dismissSecurityKeys(page: Page): Promise<void> {
  const keys = page.getByText('Save Your Security Keys');
  await expect(keys).toBeVisible({ timeout: 15_000 });
  await page.getByText('I have saved my security keys in a safe place').click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(keys).toBeHidden({ timeout: 10_000 });
}

/** Alice creates an invite; Bob opens the link and accepts it. */
export async function createAndAcceptInvite(alice: Profile, bob: Profile): Promise<void> {
  await chooseChatAction(alice.page, 'Invite link');
  const dialog = alice.page.locator('dialog[open]');
  const input = dialog.getByLabel('Invite link');
  await expect(input).toHaveValue(/\/invite\//, { timeout: 10_000 });
  const url = await input.inputValue();
  await dialog.getByRole('button', { name: 'Close' }).click();

  await bob.page.goto(url);
  await bob.page.getByRole('button', { name: 'Accept invite' }).click();
  await expect(bob.page.getByText(alice.username).first()).toBeVisible({ timeout: 10_000 });

  await alice.page.reload();
  await expect(alice.page.getByText(bob.username).first()).toBeVisible({ timeout: 10_000 });
}

export async function chooseChatAction(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: 'Chat actions' }).click();
  await page.getByRole('menuitem', { name, exact: true }).click();
}

/** Open a chat from the contact list by peer username. */
export async function openChat(profile: Profile, peerUsername: string): Promise<void> {
  await profile.page.goto('/');
  await profile.page.getByText(peerUsername).first().click();
  await expect(profile.page).toHaveURL(/\/chat\//);
}

/** Wait for the safety code to finish loading and read it. */
export async function readSafetyCode(page: Page): Promise<string> {
  const el = page.getByTestId('safety-code');
  await expect(el).toContainText(/(\d{5} ){5}\d{5}/, { timeout: 10_000 });
  return (await el.innerText()).trim();
}

/** Open the safety-code dialog: from the composer prompt before verifying, else from the ⋯ menu. */
async function openVerifyDialog(page: Page): Promise<void> {
  const prompt = page.getByRole('button', { name: 'Verify contact to start messaging' });
  if (await prompt.isVisible().catch(() => false)) {
    await prompt.click();
    return;
  }
  await page.getByRole('button', { name: 'Chat options' }).click();
  await page.getByRole('menuitem', { name: /Security & verification|Verify contact/ }).click();
}

/**
 * Both sides open the verification dialog, confirm identical pairwise
 * safety codes, then both verify.
 */
export async function verifyPair(a: Profile, b: Profile): Promise<void> {
  await openChat(a, b.username);
  await openVerifyDialog(a.page);
  const codeA = await readSafetyCode(a.page);

  await openChat(b, a.username);
  await openVerifyDialog(b.page);
  const codeB = await readSafetyCode(b.page);

  expect(codeA).toMatch(/^(\d{5} ){5}\d{5}$/);
  expect(codeA).toBe(codeB);

  await a.page.getByRole('button', { name: 'Mark as verified' }).click();
  await b.page.getByRole('button', { name: 'Mark as verified' }).click();

  await expect(a.page.getByRole('textbox', { name: 'Message input' })).toBeVisible({ timeout: 10_000 });
  await expect(b.page.getByRole('textbox', { name: 'Message input' })).toBeVisible({ timeout: 10_000 });
}

/** Direct database access for verifying encryption boundary against PostgreSQL. */
export function testDb(): pg.Client {
  return new pg.Client({
    host: 'localhost',
    port: Number(process.env['E2E_PGPORT'] ?? 5533),
    user: 'relayview',
    password: 'relayview-local-dev',
    database: 'postgres',
  });
}

/** Send a message through the visible composer. */
export async function sendMessage(page: Page, text: string): Promise<void> {
  const composer = page.getByRole('textbox', { name: 'Message input' });
  await composer.fill(text);
  await composer.press('Enter');
}

/** Pick a file through the compact + composer menu (Attach file / Photo or video). */
export async function attachViaComposer(
  page: Page,
  item: 'Attach file' | 'Photo or video',
  files: FilePayload,
): Promise<void> {
  await page.getByRole('button', { name: 'Message options' }).click();
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('menuitem', { name: item }).click(),
  ]);
  await chooser.setFiles(files);
}

/**
 * Outgoing status (Sent / Delivered / Read) is revealed by swiping the
 * sender's own bubble to the left. Returns the revealed status element.
 */
export async function revealMessageStatus(page: Page, phrase: string, hide = false) {
  const article = page.getByRole('article').filter({ hasText: phrase });
  const bubble = article.getByText(phrase).first();
  const status = article.locator('[aria-label="Message status"]');
  if (hide ? (await status.count()) > 0 : (await status.count()) === 0) {
    // Hovering shows the message action bar, which shifts the bottom-pinned list up;
    // move the mouse onto the message first, then measure where the bubble settled.
    const initial = await bubble.boundingBox();
    if (!initial) throw new Error('Message bubble is not visible');
    await page.mouse.move(initial.x + initial.width / 2, initial.y + initial.height / 2);
    await page.waitForTimeout(300);
    const box = await bubble.boundingBox();
    if (!box) throw new Error('Message bubble is not visible');
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    const touch = await page.evaluate(() => window.matchMedia('(hover: none)').matches);
    if (touch) {
      // Touch screens: swipe with real touch events.
      const cdp = await page.context().newCDPSession(page);
      try {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
        for (let step = 1; step <= 8; step++) {
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x - 80 * step / 8, y }] });
        }
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      } finally {
        await cdp.detach();
      }
    } else {
      // Desktop: leftward mouse drag (hover actions are already settled above).
      await page.mouse.move(x, y);
      await page.mouse.down();
      for (let step = 1; step <= 8; step++) await page.mouse.move(x - 90 * step / 8, y);
      await page.mouse.up();
    }
  }
  if (hide) await expect(status).toHaveCount(0);
  else await expect(status).toBeVisible();
  return status;
}
