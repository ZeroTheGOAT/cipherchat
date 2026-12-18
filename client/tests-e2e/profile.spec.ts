/**
 * Profile & account management flows: clean profile UI, renaming,
 * password change, encrypted backup export, and account deletion.
 */

import { test, expect } from '@playwright/test';
import {
  createAndAcceptInvite,
  openChat,
  signupProfile,
  uniqueName,
  type Profile,
} from './helpers.ts';

test('profile dialog is clean and exposes account controls without clutter', async ({ browser }) => {
  const user = await signupProfile(browser, uniqueName('prof'));
  try {
    await user.page.getByRole('button', { name: user.username }).click();
    const dialog = user.page.locator('dialog[open]');
    await expect(dialog.getByRole('heading', { name: 'Profile' })).toBeVisible();
    await expect(dialog.getByRole('heading', { name: `@${user.username}` })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Change password' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Export' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Sign out' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Delete account' })).toBeVisible();
  } finally {
    await user.context.close();
  }
});

test('username change updates the app and propagates to contacts', async ({ browser }) => {
  const alice = await signupProfile(browser, uniqueName('rena'));
  const bob = await signupProfile(browser, uniqueName('renb'));
  try {
    await createAndAcceptInvite(alice, bob);

    await alice.page.goto('/');
    await alice.page.getByRole('button', { name: alice.username }).click();
    const dialog = alice.page.locator('dialog[open]');
    await dialog.getByRole('button', { name: 'Edit' }).click();
    const renamed = `${alice.username}x`;
    await dialog.getByLabel('New username').fill(renamed);
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(alice.page.getByText('Username updated').first()).toBeVisible();

    await expect(alice.page.getByRole('button', { name: renamed })).toBeVisible();
    await alice.page.keyboard.press('Escape');

    await bob.page.reload();
    await expect(bob.page.getByText(renamed).first()).toBeVisible({ timeout: 10_000 });

    await alice.page.getByRole('button', { name: renamed }).click();
    await alice.page.locator('dialog[open]').getByRole('button', { name: 'Sign out' }).click();
    await expect(alice.page.getByRole('button', { name: 'Sign in' })).toBeVisible({ timeout: 10_000 });
    await alice.page.getByLabel('Username').fill(renamed);
    await alice.page.getByRole('textbox', { name: /^Password/ }).fill('password-123');
    await alice.page.getByRole('button', { name: 'Sign in' }).click();
    await expect(alice.page.getByRole('button', { name: 'Chat actions' })).toBeVisible({ timeout: 15_000 });
  } finally {
    await alice.context.close();
    await bob.context.close();
  }
});

test('taken usernames are rejected inline', async ({ browser }) => {
  const alice = await signupProfile(browser, uniqueName('taka'));
  const bob = await signupProfile(browser, uniqueName('takb'));
  try {
    await alice.page.getByRole('button', { name: alice.username }).click();
    const dialog = alice.page.locator('dialog[open]');
    await dialog.getByRole('button', { name: 'Edit' }).click();
    await dialog.getByLabel('New username').fill(bob.username);
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog.getByText('That username is taken.')).toBeVisible();
  } finally {
    await alice.context.close();
    await bob.context.close();
  }
});

test('password change updates credentials cleanly', async ({ browser }) => {
  const user = await signupProfile(browser, uniqueName('pass'));
  try {
    await user.page.getByRole('button', { name: user.username }).click();
    const dialog = user.page.locator('dialog[open]');
    await dialog.getByRole('button', { name: 'Change password' }).click();

    await dialog.getByLabel('Current password').fill('wrong-password');
    await dialog.getByLabel('New password', { exact: true }).fill('new-password-456');
    await dialog.getByLabel('Confirm new password').fill('new-password-456');
    await dialog.getByRole('button', { name: 'Update' }).click();
    await expect(dialog.getByText('Incorrect password.')).toBeVisible();

    await dialog.getByLabel('Current password').fill('password-123');
    await dialog.getByRole('button', { name: 'Update' }).click();
    await expect(user.page.getByText('Password updated').first()).toBeVisible();

    await user.page.locator('dialog[open]').getByRole('button', { name: 'Sign out' }).click();
    await expect(user.page.getByRole('button', { name: 'Sign in' })).toBeVisible({ timeout: 10_000 });

    await user.page.getByLabel('Username').fill(user.username);
    await user.page.getByRole('textbox', { name: /^Password/ }).fill('password-123');
    await user.page.getByRole('button', { name: 'Sign in' }).click();
    await expect(user.page.getByText('Wrong username or password.')).toBeVisible();

    await user.page.getByRole('textbox', { name: /^Password/ }).fill('new-password-456');
    await user.page.getByRole('button', { name: 'Sign in' }).click();
    await expect(user.page.getByRole('button', { name: 'Chat actions' })).toBeVisible({ timeout: 15_000 });
  } finally {
    await user.context.close();
  }
});

test('account deletion requires the password and removes access', async ({ browser }) => {
  const alice: Profile = await signupProfile(browser, uniqueName('dela'));
  const bob: Profile = await signupProfile(browser, uniqueName('delb'));
  try {
    await createAndAcceptInvite(alice, bob);

    await alice.page.goto('/');
    await alice.page.getByRole('button', { name: alice.username }).click();
    const dialog = alice.page.locator('dialog[open]');
    await dialog.getByRole('button', { name: 'Delete account' }).click();

    await dialog.getByRole('textbox', { name: 'Confirm password' }).fill('wrong-password');
    await dialog.getByRole('button', { name: 'Permanently delete' }).click();
    await expect(dialog.getByText('Incorrect password.')).toBeVisible();

    await dialog.getByRole('textbox', { name: 'Confirm password' }).fill('password-123');
    await dialog.getByRole('button', { name: 'Permanently delete' }).click();
    await expect(alice.page.getByRole('button', { name: 'Sign in' })).toBeVisible({ timeout: 10_000 });

    await alice.page.getByLabel('Username').fill(alice.username);
    await alice.page.getByRole('textbox', { name: /^Password/ }).fill('password-123');
    await alice.page.getByRole('button', { name: 'Sign in' }).click();
    await expect(alice.page.getByText('Wrong username or password.')).toBeVisible();

    await bob.page.reload();
    await expect(bob.page.getByText(alice.username)).toHaveCount(0, { timeout: 10_000 });
  } finally {
    await alice.context.close();
    await bob.context.close();
  }
});

test('a vanished conversation url does not stick on a spinner', async ({ browser }) => {
  const alice = await signupProfile(browser, uniqueName('gonea'));
  const bob = await signupProfile(browser, uniqueName('goneb'));
  try {
    await createAndAcceptInvite(alice, bob);
    await openChat(bob, alice.username);
    const url = bob.page.url();

    await alice.page.goto('/');
    await alice.page.getByRole('button', { name: alice.username }).click();
    const dialog = alice.page.locator('dialog[open]');
    await dialog.getByRole('button', { name: 'Delete account' }).click();
    await dialog.getByRole('textbox', { name: 'Confirm password' }).fill('password-123');
    await dialog.getByRole('button', { name: 'Permanently delete' }).click();
    await expect(alice.page.getByRole('button', { name: 'Sign in' })).toBeVisible({ timeout: 10_000 });

    await bob.page.reload();
    await bob.page.goto(url);
    await expect(bob.page).not.toHaveURL(/\/chat\//, { timeout: 10_000 });
  } finally {
    await alice.context.close();
    await bob.context.close();
  }
});
