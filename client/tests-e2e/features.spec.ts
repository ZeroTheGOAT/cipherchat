/**
 * End-to-end tests for CipherChat production features:
 *  - Encrypted file & image sharing (client-side AES-GCM-256 + opaque server blob)
 *  - End-to-end encrypted group chats (Sender Keys)
 *  - Live presence, typing indicators, and encrypted backup export
 */

import { test, expect, devices, type Locator, type Page } from '@playwright/test';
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

test.use({ launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] } });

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

test('records, previews, and sends playable audio to a peer', async ({ browser }) => {
  const alice = await signupProfile(browser, uniqueName('voa'), { permissions: ['microphone'] });
  const bob = await signupProfile(browser, uniqueName('vob'));
  try {
    await createAndAcceptInvite(alice, bob);
    await verifyPair(alice, bob);
    await openChat(alice, bob.username);
    await openChat(bob, alice.username);

    const record = alice.page.getByRole('button', { name: 'Record voice message' });
    await record.click();
    await expect(alice.page.getByText('Recording voice message…')).toBeVisible();
    await alice.page.getByRole('button', { name: 'Cancel recording' }).click();
    await expect(record).toBeVisible();
    await expect(alice.page.getByLabel('Audio preview')).toHaveCount(0);

    await record.click();
    const stop = alice.page.getByRole('button', { name: 'Stop recording' });
    await expect(stop).toBeEnabled();
    await alice.page.waitForTimeout(350); // Capture a short sample from the fake microphone.
    await stop.click();
    await expect(alice.page.getByLabel('Audio preview')).toBeVisible();
    await alice.page.getByRole('button', { name: 'Send audio' }).click();

    const audio = bob.page.getByTestId('message-scroll').locator('audio');
    await expect(audio).toBeVisible();
    await audio.evaluate((element) => {
      element.muted = true;
      return element.play();
    });
    await expect.poll(() => audio.evaluate((element) => element.currentTime)).toBeGreaterThan(0);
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

    await bob.page.getByRole('article').filter({ hasText: secretMsg }).press('Shift+Enter');
    await sendMessage(bob.page, 'Group reply');
    await expect(carol.page.getByRole('article').filter({ hasText: 'Group reply' })).toContainText(secretMsg);
  } finally {
    await alice.context.close();
    await bob.context.close();
    await carol.context.close();
  }
});

async function expectFullscreen(page: Page, dialog: Locator) {
  const { width, height } = await page.evaluate(() => ({ width: window.innerWidth, height: window.visualViewport!.height }));
  await expect.poll(async () => {
    const box = await dialog.boundingBox();
    return box && [Math.round(box.x), Math.round(box.y), Math.round(box.width), Math.round(box.height)];
  }).toEqual([0, 0, Math.round(width), Math.round(height)]);
}

test('preview and send media on mobile, with full-screen viewing and a photo countdown', async ({ browser }) => {
  const alice = await signupProfile(browser, uniqueName('ona'), devices['Pixel 7']);
  const bob = await signupProfile(browser, uniqueName('onb'), devices['Pixel 7']);
  try {
    await createAndAcceptInvite(alice, bob);
    await verifyPair(alice, bob);
    const photoData = await alice.page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 300;
      canvas.height = 480;
      const drawing = canvas.getContext('2d')!;
      const gradient = drawing.createLinearGradient(0, 0, canvas.width, canvas.height);
      gradient.addColorStop(0, 'royalblue');
      gradient.addColorStop(1, 'darkorange');
      drawing.fillStyle = gradient;
      drawing.fillRect(0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/png').split(',')[1]!;
    });
    const photo = {
      name: 'private-photo.png',
      mimeType: 'image/png',
      buffer: Buffer.from(photoData, 'base64'),
    };
    const fileInput = alice.page.locator('input[type="file"]');
    const photoPreview = alice.page.getByRole('dialog', { name: 'Preview photo' });
    const [photoPicker] = await Promise.all([
      alice.page.waitForEvent('filechooser'),
      alice.page.getByRole('button', { name: 'Add photo' }).tap(),
    ]);
    await expect(fileInput).toHaveAttribute('accept', 'image/*');
    await photoPicker.setFiles(photo);
    await expectFullscreen(alice.page, photoPreview);
    await expect(photoPreview).toHaveCSS('background-color', 'rgb(27, 27, 27)');
    await expect(photoPreview.getByRole('img', { name: 'Photo preview' })).toHaveCSS('object-fit', 'contain');
    await photoPreview.getByRole('combobox', { name: 'Media visibility' }).click();
    await alice.page.getByRole('option', { name: 'View once · 5 seconds' }).click();
    await photoPreview.getByRole('button', { name: 'Send photo', exact: true }).click();
    await expect(alice.page.getByText('View-once photo sent')).toBeVisible();

    const openPhoto = bob.page.getByRole('button', { name: 'Open photo once' });
    await expect(openPhoto).toBeVisible();
    const openedRequest = bob.page.waitForRequest((request) => request.method() === 'POST' && request.url().endsWith('/view'));
    await openPhoto.click();
    const viewUrl = (await openedRequest).url();
    const viewer = bob.page.getByRole('dialog', { name: 'View-once photo' });
    await expectFullscreen(bob.page, viewer);
    await expect(viewer).toHaveCSS('background-color', 'rgb(27, 27, 27)');
    const viewedPhoto = viewer.getByRole('img', { name: 'View-once photo' });
    const progress = viewer.getByRole('progressbar', { name: 'Photo viewing time' });
    await expect(viewedPhoto).toHaveCSS('object-fit', 'contain');
    await expect(progress).toHaveAttribute('aria-valuemax', '5');
    await expect.poll(async () => Number(await progress.getAttribute('aria-valuenow'))).toBeGreaterThan(0.25);
    expect((await progress.boundingBox())!.y).toBeLessThan((await viewedPhoto.boundingBox())!.y);
    await expect(viewer.getByRole('button', { name: /download/i })).toHaveCount(0);
    expect((await bob.context.request.get(viewUrl.replace(/\/view$/, ''))).status()).toBe(404);
    expect((await bob.context.request.post(viewUrl)).status()).toBe(410);
    expect((await alice.context.request.post(viewUrl)).status()).toBe(404);
    await expect(alice.page.getByText('Photo viewed')).toBeVisible();
    await expect(viewer).toHaveCount(0, { timeout: 8_000 });
    await bob.page.reload();
    await expect(bob.page.getByText('Photo viewed')).toBeVisible();
    await expect(openPhoto).toHaveCount(0);
    await alice.page.reload();
    await expect(alice.page.getByText('Photo viewed')).toBeVisible();

    const messageInput = alice.page.getByRole('textbox', { name: 'Message input' });
    await messageInput.fill('Photo caption draft');
    await fileInput.setInputFiles({ ...photo, name: 'chat-photo.png' });
    await expect(photoPreview.getByRole('textbox', { name: 'Caption' })).toHaveValue('Photo caption draft');
    await photoPreview.getByRole('button', { name: 'Close' }).click();
    await expect(messageInput).toHaveText('Photo caption draft');
    await expect(bob.page.getByRole('button', { name: 'Open photo: chat-photo.png' })).toHaveCount(0);
    await fileInput.setInputFiles({ ...photo, name: 'chat-photo.png' });
    await expect(photoPreview.getByRole('combobox', { name: 'Media visibility' })).toContainText('Keep in chat');
    await photoPreview.getByRole('button', { name: 'Send photo' }).click();
    await bob.page.getByRole('button', { name: 'Open photo: chat-photo.png' }).tap();
    const keptPhoto = bob.page.getByRole('dialog', { name: 'Photo', exact: true });
    await expectFullscreen(bob.page, keptPhoto);
    await expect(keptPhoto.getByText('Photo caption draft')).toBeVisible();
    await expect(keptPhoto.getByRole('button', { name: 'Download' })).toBeVisible();
    await expect(keptPhoto.getByRole('progressbar')).toHaveCount(0);
    await keptPhoto.getByRole('button', { name: 'Close' }).tap();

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
    await fileInput.setInputFiles({
      name: 'private-video.webm', mimeType: 'video/webm', buffer: Buffer.from(clip),
    });
    const videoPreview = alice.page.getByRole('dialog', { name: 'Preview video' });
    await videoPreview.getByRole('combobox', { name: 'Media visibility' }).click();
    await alice.page.getByRole('option', { name: 'View once', exact: true }).click();
    await videoPreview.getByRole('button', { name: 'Send video', exact: true }).click();
    await expect(alice.page.getByText('View-once video sent')).toBeVisible();
    await bob.page.getByRole('button', { name: 'Open video once' }).click();
    const videoViewer = bob.page.getByRole('dialog', { name: 'View-once video' });
    const video = videoViewer.locator('video');
    await expect(video).toBeVisible();
    await video.evaluate(async (element) => { element.muted = true; await element.play(); });
    await expect(videoViewer).toHaveCount(0);
    await expect(bob.page.getByText('Video viewed')).toBeVisible();
    await expect(alice.page.getByText('Video viewed')).toBeVisible();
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
