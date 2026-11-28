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

test('holds to record, cancels on a left swipe, and sends playable audio on release', async ({ browser }) => {
  const alice = await signupProfile(browser, uniqueName('voa'), { ...devices['Pixel 7'], permissions: ['microphone'], colorScheme: 'dark' });
  const bob = await signupProfile(browser, uniqueName('vob'), { ...devices['Pixel 7'], colorScheme: 'dark', viewport: { width: 320, height: 700 } });
  try {
    await createAndAcceptInvite(alice, bob);
    await verifyPair(alice, bob);
    await openChat(alice, bob.username);
    await openChat(bob, alice.username);

    const record = alice.page.getByRole('button', { name: 'Record voice message' });
    await expect(record).toBeEnabled();
    const bounds = (await record.boundingBox())!;
    const point = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
    const input = await alice.context.newCDPSession(alice.page);
    const recording = alice.page.getByText('Recording voice message…');
    const transcript = bob.page.getByTestId('message-scroll');

    await record.tap();
    await expect(recording).toHaveCount(0);

    await input.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    await expect(recording).toBeVisible();
    await input.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: point.x - 80, y: point.y }] });
    await input.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(recording).toHaveCount(0);
    await expect(transcript.locator('audio')).toHaveCount(0);

    await input.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    await expect(recording).toBeVisible();
    await alice.page.waitForTimeout(1300); // Keep enough audio to test pause and seeking.
    await input.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(alice.page.getByRole('button', { name: 'Send audio' })).toHaveCount(0);

    const sentVoice = alice.page.getByRole('group', { name: 'Voice message · Not listened' });
    const receivedVoice = bob.page.getByRole('group', { name: 'Voice message · Not listened' });
    for (const voice of [sentVoice, receivedVoice]) {
      const avatar = voice.getByRole('img', { name: alice.username });
      await expect(avatar).toBeVisible();
      const initial = await avatar.locator('.astryx-avatar-fallback').evaluate((element) => getComputedStyle(element, '::before').content);
      expect(initial.split(' / ')[0]).toBe(JSON.stringify(alice.username[0]!.toUpperCase()));
    }
    await expect(receivedVoice.locator('[data-audio-waveform]')).toHaveAttribute('data-audio-waveform', 'decoded');
    const originalColor = await sentVoice.evaluate((element) => getComputedStyle(element).color);

    const senderAudio = sentVoice.locator('audio');
    await senderAudio.evaluate((element) => { element.muted = true; });
    await sentVoice.getByRole('button', { name: 'Play audio' }).tap();
    await expect.poll(() => senderAudio.evaluate((element) => element.currentTime)).toBeGreaterThan(0);
    await sentVoice.getByRole('button', { name: 'Pause audio' }).tap();
    await expect(sentVoice).toBeVisible();

    const audio = transcript.locator('audio');
    const play = transcript.getByRole('button', { name: 'Play audio' });
    await expect(play).toBeVisible();
    await expect(audio).toHaveCount(1);
    await audio.evaluate((element) => { element.muted = true; });
    const position = transcript.getByRole('slider', { name: 'Audio playback position' });
    await expect(position).toBeEnabled();
    expect((await transcript.locator('[data-audio-progress]').boundingBox())!.width).toBeGreaterThan(90);
    await position.press('ArrowRight');
    await expect(receivedVoice).toBeVisible();
    await play.tap();
    const pause = transcript.getByRole('button', { name: 'Pause audio' });
    await expect(pause).toBeVisible();
    await expect.poll(() => audio.evaluate((element) => element.played.length)).toBeGreaterThan(0);
    await pause.tap();
    const listenedVoice = alice.page.getByRole('group', { name: 'Voice message · Listened' });
    await expect(listenedVoice).not.toHaveCSS('color', originalColor);
    await expect(bob.page.getByRole('group', { name: 'Voice message · Listened' })).toBeVisible();
    await expect(play).toBeVisible();
    await expect(audio).toHaveJSProperty('paused', true);
    await position.press('Home');
    await expect.poll(() => audio.evaluate((element) => element.currentTime)).toBeLessThan(0.1);
    await alice.page.reload();
    await expect(listenedVoice).toBeVisible();

    // A short mono 16-bit PCM WAV for the attached-audio path.
    const clip = Buffer.alloc(44 + 4000);
    clip.write('RIFF', 0);
    clip.writeUInt32LE(clip.length - 8, 4);
    clip.write('WAVEfmt ', 8);
    clip.writeUInt32LE(16, 16);
    clip.writeUInt16LE(1, 20);
    clip.writeUInt16LE(1, 22);
    clip.writeUInt32LE(8000, 24);
    clip.writeUInt32LE(16000, 28);
    clip.writeUInt16LE(2, 32);
    clip.writeUInt16LE(16, 34);
    clip.write('data', 36);
    clip.writeUInt32LE(clip.length - 44, 40);
    await alice.page.locator('input[type="file"]').setInputFiles({
      name: 'private-audio.wav', mimeType: 'audio/wav', buffer: clip,
    });
    await alice.page.getByRole('button', { name: 'Limit audio to one play' }).click();
    await alice.page.getByRole('button', { name: 'Send audio', exact: true }).click();
    await expect(alice.page.getByRole('img', { name: 'Audio · Available to view once' })).toBeVisible();
    const openAudio = transcript.getByRole('button', { name: 'Open audio once' });
    await openAudio.tap();
    const viewer = bob.page.getByRole('dialog', { name: 'View-once audio' });
    await expect(viewer).toBeVisible();
    await viewer.locator('audio').evaluate((element) => { element.muted = true; });
    await viewer.getByRole('button', { name: 'Play audio' }).tap();
    await expect(viewer).toHaveCount(0);
    await expect(openAudio).toHaveCount(0);
    await expect(bob.page.getByRole('img', { name: 'Audio · Viewed' })).toBeVisible();
    await expect(alice.page.getByRole('img', { name: 'Audio · Viewed' })).toBeVisible();
  } finally {
    await alice.context.close();
    await bob.context.close();
  }
});

test('encrypted group chat creates group and delivers E2EE messages via Sender Keys', async ({ browser }) => {
  const alice = await signupProfile(browser, uniqueName('grpa'), { permissions: ['microphone'] });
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

    await alice.page.getByRole('button', { name: 'Record voice message' }).focus();
    await alice.page.keyboard.down('Space');
    await expect(alice.page.getByText('Recording voice message…')).toBeVisible();
    await alice.page.waitForTimeout(250);
    await alice.page.keyboard.up('Space');
    for (const peer of [bob, carol]) {
      await expect(peer.page.getByRole('button', { name: 'Play audio' })).toBeVisible();
    }
    await bob.page.getByRole('button', { name: 'Play audio' }).click();
    await expect(alice.page.getByRole('group', { name: 'Voice message · Listened' })).toBeVisible();
    await expect(bob.page.getByRole('group', { name: 'Voice message · Listened' })).toBeVisible();
    await expect(carol.page.getByRole('group', { name: 'Voice message · Not listened' })).toBeVisible();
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
  const bob = await signupProfile(browser, uniqueName('onb'), { ...devices['Pixel 7'], colorScheme: 'dark' });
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
    const availablePhoto = alice.page.getByRole('img', { name: 'Photo · Available to view once' });
    await expect(availablePhoto).toHaveText('Photo');
    const availableColor = await availablePhoto.evaluate((element) => getComputedStyle(element).color);

    const openPhoto = bob.page.getByRole('button', { name: 'Open photo once' });
    await expect(openPhoto).toBeVisible();
    const unopenedColor = await openPhoto.evaluate((element) => getComputedStyle(element).color);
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
    const viewedByPeer = alice.page.getByRole('img', { name: 'Photo · Viewed' });
    await expect(viewedByPeer).toHaveText('Photo');
    await expect(viewedByPeer).not.toHaveCSS('color', availableColor);
    await expect(viewer).toHaveCount(0, { timeout: 8_000 });
    await bob.page.reload();
    const viewedPhotoIndicator = bob.page.getByRole('img', { name: 'Photo · Viewed' });
    await expect(viewedPhotoIndicator).toBeVisible();
    await expect(viewedPhotoIndicator).not.toHaveCSS('color', unopenedColor);
    await expect(openPhoto).toHaveCount(0);
    await alice.page.reload();
    await expect(viewedByPeer).toBeVisible();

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
    const photoTile = bob.page.getByRole('button', { name: 'Open photo: chat-photo.png' });
    const photoBubble = photoTile.locator('xpath=ancestor::*[contains(@class, "astryx-chat-message-bubble")]');
    await expect(photoBubble).toHaveCSS('padding-inline-start', '0px');
    expect((await photoTile.boundingBox())?.width).toBe((await photoBubble.boundingBox())?.width);
    await photoTile.tap();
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
    await expect(alice.page.getByRole('img', { name: 'Video · Available to view once' })).toHaveText('Video');
    await bob.page.getByRole('button', { name: 'Open video once' }).click();
    const videoViewer = bob.page.getByRole('dialog', { name: 'View-once video' });
    const video = videoViewer.locator('video');
    await expect(video).toBeVisible();
    await video.evaluate(async (element) => { element.muted = true; await element.play(); });
    await expect(videoViewer).toHaveCount(0);
    await expect(bob.page.getByRole('img', { name: 'Video · Viewed' })).toHaveText('Video');
    await expect(alice.page.getByRole('img', { name: 'Video · Viewed' })).toHaveText('Video');

    await fileInput.setInputFiles({
      name: 'chat-video.webm', mimeType: 'video/webm', buffer: Buffer.from(clip),
    });
    await videoPreview.getByRole('button', { name: 'Send video', exact: true }).click();
    const inlineVideo = bob.page.getByLabel('chat-video.webm', { exact: true });
    await expect(inlineVideo).toBeVisible();
    await expect(inlineVideo).toHaveJSProperty('controls', true);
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
