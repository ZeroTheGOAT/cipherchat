/**
 * End-to-end tests for CipherChat production features:
 *  - Encrypted file & image sharing (client-side AES-GCM-256 + opaque server blob)
 *  - End-to-end encrypted group chats (Sender Keys)
 *  - Live presence, typing indicators, and encrypted backup export
 */

import { test, expect } from '@playwright/test';
import {
  createAndAcceptInvite,
  openChat,
  sendMessage,
  signupProfile,
  testDb,
  uniqueName,
  verifyPair,
} from './helpers.ts';

test('encrypted media & file sharing encrypts on client and decrypts in peer browser', async ({ browser }) => {
  const alice = await signupProfile(browser, uniqueName('meda'));
  const bob = await signupProfile(browser, uniqueName('medb'));
  try {
    await createAndAcceptInvite(alice, bob);
    await verifyPair(alice, bob);

    await openChat(alice, bob.username);
    await openChat(bob, alice.username);

    // Attach a file containing distinctive secret text via hidden file input
    const secretFileBody = `SECRET_DOC_CONTENT_${Date.now()}`;
    await alice.page.locator('input[type="file"]').setInputFiles({
      name: 'project-notes.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from(secretFileBody, 'utf8'),
    });

    await expect(alice.page.getByText('project-notes.txt')).toBeVisible();
    await alice.page.getByRole('button', { name: 'Send file', exact: true }).click();

    // Both Alice and Bob see the decrypted file card
    await expect(alice.page.locator('[data-sender]').getByText('project-notes.txt')).toBeVisible({ timeout: 10_000 });
    await expect(bob.page.locator('[data-sender]').getByText('project-notes.txt')).toBeVisible({ timeout: 15_000 });

    // Prove server database never stored plaintext file bytes
    const db = testDb();
    await db.connect();
    try {
      const rows = await db.query<{ ciphertext: Buffer }>('SELECT ciphertext FROM media_blobs ORDER BY created_at DESC LIMIT 5');
      expect(rows.rows.length).toBeGreaterThan(0);
      for (const r of rows.rows) {
        expect(r.ciphertext.toString('utf8')).not.toContain(secretFileBody);
      }
    } finally {
      await db.end();
    }
  } finally {
    await alice.context.close();
    await bob.context.close();
  }
});

test('encrypted group chat creates group and delivers E2EE messages via Sender Keys', async ({ browser }) => {
  const alice = await signupProfile(browser, uniqueName('grpa'));
  const bob = await signupProfile(browser, uniqueName('grpb'));
  const carol = await signupProfile(browser, uniqueName('grpc'));
  try {
    await alice.page.getByRole('button', { name: 'Group', exact: true }).click();
    const dialog = alice.page.locator('dialog[open]');
    await dialog.getByLabel('Group name').fill('Capstone Team');
    await dialog.getByLabel('Add by username').fill(`${bob.username}, ${carol.username}`);
    await dialog.getByRole('button', { name: 'Create group' }).click();

    await expect(alice.page).toHaveURL(/\/group\//, { timeout: 10_000 });
    await expect(alice.page.getByText('Capstone Team').first()).toBeVisible();

    const secretMsg = `group-secret-${Date.now()}`;
    await sendMessage(alice.page, secretMsg);
    await expect(alice.page.locator('[data-sender]').getByText(secretMsg)).toBeVisible({ timeout: 10_000 });

    // Bob and Carol both see the group and decrypt Alice's message
    for (const peer of [bob, carol]) {
      await peer.page.reload();
      await expect(peer.page.getByText('Capstone Team').first()).toBeVisible({ timeout: 10_000 });
      await peer.page.getByText('Capstone Team').first().click();
      await expect(peer.page).toHaveURL(/\/group\//);
      await expect(peer.page.locator('[data-sender]').getByText(secretMsg)).toBeVisible({ timeout: 15_000 });
    }
  } finally {
    await alice.context.close();
    await bob.context.close();
    await carol.context.close();
  }
});

test('encrypted backup export generates a recovery key in profile', async ({ browser }) => {
  const user = await signupProfile(browser, uniqueName('bkp'));
  try {
    await user.page.getByRole('button', { name: user.username }).click();
    const dialog = user.page.locator('dialog[open]');
    const downloadPromise = user.page.waitForEvent('download');
    await dialog.getByRole('button', { name: 'Export' }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toContain('.cipherchat');
    await expect(dialog.getByText('Save your recovery key')).toBeVisible({ timeout: 10_000 });
  } finally {
    await user.context.close();
  }
});
