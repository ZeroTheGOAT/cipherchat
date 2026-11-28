/**
 * End-to-end tests for CipherChat production features:
 *  - Encrypted file & image sharing (client-side AES-GCM-256 + opaque server blob)
 *  - End-to-end encrypted group chats (Sender Keys)
 *  - Live presence, typing indicators, and encrypted backup export
 */

import { test, expect } from '@playwright/test';
import {
  chooseChatAction,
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
    await chooseChatAction(alice.page, 'Create group');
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

    await bob.page.getByRole('article').filter({ hasText: secretMsg }).getByRole('button', { name: 'Reply' }).click();
    await sendMessage(bob.page, 'Group reply');
    await expect(carol.page.getByRole('article').filter({ hasText: 'Group reply' })).toContainText(secretMsg);
  } finally {
    await alice.context.close();
    await bob.context.close();
    await carol.context.close();
  }
});

test('view-once photos expire on the timer and videos close after playback', async ({ browser }) => {
  const alice = await signupProfile(browser, uniqueName('ona'));
  const bob = await signupProfile(browser, uniqueName('onb'));
  try {
    await createAndAcceptInvite(alice, bob);
    await verifyPair(alice, bob);
    await alice.page.locator('input[type="file"]').setInputFiles({
      name: 'private-photo.png',
      mimeType: 'image/png',
      buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf2cAAAAASUVORK5CYII=', 'base64'),
    });
    await alice.page.getByRole('combobox', { name: 'Media visibility' }).click();
    await alice.page.getByRole('option', { name: 'View once · 5 seconds' }).click();
    await alice.page.getByRole('button', { name: 'Send file', exact: true }).click();
    await expect(alice.page.getByText('View-once photo sent')).toBeVisible();

    const openPhoto = bob.page.getByRole('button', { name: 'Open photo once' });
    await expect(openPhoto).toBeVisible();
    const openedRequest = bob.page.waitForRequest((request) => request.method() === 'POST' && request.url().endsWith('/view'));
    await openPhoto.click();
    const viewUrl = (await openedRequest).url();
    const viewer = bob.page.locator('dialog[open]');
    await expect(viewer.getByRole('img', { name: 'View-once photo' })).toBeVisible();
    await expect(viewer.getByText(/seconds remaining/)).toBeVisible();
    await expect(viewer.getByRole('button', { name: /download/i })).toHaveCount(0);
    expect((await bob.context.request.get(viewUrl.replace(/\/view$/, ''))).status()).toBe(404);
    expect((await bob.context.request.post(viewUrl)).status()).toBe(410);
    await expect(viewer).toHaveCount(0, { timeout: 8_000 });
    await bob.page.reload();
    await expect(bob.page.getByText('View-once photo opened')).toBeVisible();
    await expect(openPhoto).toHaveCount(0);

    const clip = await alice.page.evaluate(async () => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 32;
      const context = canvas.getContext('2d')!;
      const stream = canvas.captureStream(15);
      const recorder = new MediaRecorder(stream, { mimeType: 'video/webm' });
      const chunks: Blob[] = [];
      recorder.ondataavailable = (event) => chunks.push(event.data);
      const stopped = new Promise<void>((resolve) => { recorder.onstop = () => resolve(); });
      recorder.start();
      for (let frame = 0; frame < 8; frame++) {
        context.fillStyle = frame % 2 ? 'white' : 'black';
        context.fillRect(0, 0, canvas.width, canvas.height);
        await new Promise((resolve) => window.setTimeout(resolve, 80));
      }
      recorder.stop();
      await stopped;
      stream.getTracks().forEach((track) => track.stop());
      return [...new Uint8Array(await new Blob(chunks).arrayBuffer())];
    });
    await alice.page.locator('input[type="file"]').setInputFiles({
      name: 'private-video.webm', mimeType: 'video/webm', buffer: Buffer.from(clip),
    });
    await alice.page.getByRole('combobox', { name: 'Media visibility' }).click();
    await alice.page.getByRole('option', { name: 'View once', exact: true }).click();
    await alice.page.getByRole('button', { name: 'Send file', exact: true }).click();
    await expect(alice.page.getByText('View-once video sent')).toBeVisible();
    await bob.page.getByRole('button', { name: 'Open video once' }).click();
    const video = viewer.locator('video');
    await expect(video).toBeVisible();
    await video.evaluate(async (element) => { element.muted = true; await element.play(); });
    await expect(viewer).toHaveCount(0);
    await expect(bob.page.getByText('View-once video opened')).toBeVisible();
  } finally {
    await alice.context.close();
    await bob.context.close();
  }
});

test('stealth mode hides presence across reconnects and can be turned off', async ({ browser }) => {
  const alice = await signupProfile(browser, uniqueName('hda'));
  const bob = await signupProfile(browser, uniqueName('hdb'));
  try {
    await createAndAcceptInvite(alice, bob);
    await verifyPair(alice, bob);
    await alice.page.goto('/');
    const presence = (label: string) => bob.page.getByText(label, { exact: true });
    await expect(presence('Online')).toBeVisible();

    await alice.page.getByRole('button', { name: alice.username }).click();
    const stealth = alice.page.getByRole('switch', { name: 'Stealth mode' });
    await stealth.click();
    await expect(stealth).toBeChecked();
    await expect(presence('Offline')).toBeVisible();
    await bob.page.reload();
    await expect(presence('Offline')).toBeVisible();

    await alice.page.reload();
    await alice.page.getByRole('button', { name: alice.username }).click();
    await expect(stealth).toBeChecked();
    await stealth.click();
    await expect(stealth).not.toBeChecked();
    await expect(presence('Online')).toBeVisible();
  } finally {
    await alice.context.close();
    await bob.context.close();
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
