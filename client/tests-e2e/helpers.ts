/**
 * Shared E2E helpers: two-browser-profile flows for signup, invites,
 * and mutual safety-code verification.
 */

import { expect, type Browser, type BrowserContext, type BrowserContextOptions, type Page } from '@playwright/test';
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
  await page.getByLabel('Password').fill('password-123');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('button', { name: 'Chat actions' })).toBeVisible({ timeout: 15_000 });
  return { context, page, username };
}

/** Alice creates an invite; Bob opens the link and accepts it. */
export async function createAndAcceptInvite(alice: Profile, bob: Profile): Promise<void> {
  await chooseChatAction(alice.page, 'Invite');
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

/**
 * Both sides open the verification dialog, confirm identical pairwise
 * safety codes, then both verify.
 */
export async function verifyPair(a: Profile, b: Profile): Promise<void> {
  await openChat(a, b.username);
  await a.page.getByRole('button', { name: 'Verify safety code' }).click();
  const codeA = await readSafetyCode(a.page);

  await openChat(b, a.username);
  await b.page.getByRole('button', { name: 'Verify safety code' }).click();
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
