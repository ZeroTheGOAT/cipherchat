import { expect, test } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { createAndAcceptInvite, openChat, sendMessage, signupProfile, uniqueName, verifyPair } from './helpers.ts';

test.use({
  launchOptions: {
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
  },
});

const AUDIT_DIR = '/workspace/ui-audit';

test.describe('Full-screen WhatsApp calls, in-chat call history, and #hidden search', () => {
  test('full-screen voice & video calls connect peer-to-peer and persist in-chat call history cards', async ({ browser }) => {
    mkdirSync(AUDIT_DIR, { recursive: true });

    // Mobile caller (390x844) and Desktop callee (1280x800)
    const alice = await signupProfile(browser, uniqueName('calla'), {
      viewport: { width: 390, height: 844 },
      permissions: ['microphone', 'camera'],
    });
    const bob = await signupProfile(browser, uniqueName('callb'), {
      viewport: { width: 1280, height: 800 },
      permissions: ['microphone', 'camera'],
    });

    try {
      await createAndAcceptInvite(alice, bob);
      await verifyPair(alice, bob);

      // Send an initial message so the chat timeline has mixed messages + call cards
      await sendMessage(alice.page, 'Hey, calling you in a sec!');
      await expect(bob.page.getByTestId('message-scroll').getByText('Hey, calling you in a sec!')).toBeVisible({ timeout: 10_000 });

      // 1. Voice call: Alice (mobile) calls Bob (desktop)
      await alice.page.getByRole('button', { name: 'Voice call', exact: true }).click();

      const aliceCallScreen = alice.page.getByTestId('call-screen');
      await expect(aliceCallScreen).toBeVisible({ timeout: 10_000 });
      await expect(aliceCallScreen).toHaveAttribute('data-call-kind', 'voice');

      // Verify full-screen geometry on mobile (390x844)
      const voiceBox = await aliceCallScreen.boundingBox();
      expect(voiceBox).not.toBeNull();
      expect(voiceBox!.width).toBeGreaterThanOrEqual(385);
      expect(voiceBox!.height).toBeGreaterThanOrEqual(835);

      // Bob sees full-screen incoming voice call
      const bobCallScreen = bob.page.getByTestId('call-screen');
      await expect(bobCallScreen).toBeVisible({ timeout: 10_000 });
      await expect(bobCallScreen).toHaveAttribute('data-call-phase', 'incoming');
      await expect(bobCallScreen.getByText('Incoming voice call')).toBeVisible();
      await expect(bobCallScreen.getByText('End-to-end encrypted')).toBeVisible();

      // Bob accepts -> WebRTC connects!
      await bobCallScreen.getByRole('button', { name: 'Accept' }).click();
      await expect(aliceCallScreen).toHaveAttribute('data-call-phase', 'connected', { timeout: 15_000 });
      await expect(bobCallScreen).toHaveAttribute('data-call-phase', 'connected', { timeout: 15_000 });

      // Wait ~2s so timer ticks and duration is > 0
      await alice.page.waitForTimeout(1800);
      await expect(aliceCallScreen.getByTestId('call-status')).toContainText(/00:0[1-9]/);

      // Capture mobile full-screen voice call screenshot
      await alice.page.screenshot({ path: `${AUDIT_DIR}/v7-voice-call-mobile.png` });

      // End voice call
      await aliceCallScreen.getByRole('button', { name: 'End call' }).click();
      await expect(aliceCallScreen).toBeHidden({ timeout: 5_000 });
      await expect(bobCallScreen).toBeHidden({ timeout: 5_000 });

      // Both peers immediately see the in-chat Voice call history card
      const aliceVoiceCard = alice.page.getByTestId('call-history-card').first();
      await expect(aliceVoiceCard).toBeVisible({ timeout: 10_000 });
      await expect(aliceVoiceCard).toContainText('Voice call');
      await expect(aliceVoiceCard).toContainText(/\d+ sec/);

      const bobVoiceCard = bob.page.getByTestId('call-history-card').first();
      await expect(bobVoiceCard).toBeVisible({ timeout: 10_000 });
      await expect(bobVoiceCard).toContainText('Voice call');

      // 2. Video call: Bob (desktop) calls Alice (mobile)
      await bob.page.getByRole('button', { name: 'Video call', exact: true }).click();
      await expect(bobCallScreen).toBeVisible({ timeout: 10_000 });
      await expect(bobCallScreen).toHaveAttribute('data-call-kind', 'video');

      // Verify full-screen geometry on desktop (1280x800)
      const videoBox = await bobCallScreen.boundingBox();
      expect(videoBox).not.toBeNull();
      expect(videoBox!.width).toBeGreaterThanOrEqual(1270);
      expect(videoBox!.height).toBeGreaterThanOrEqual(790);

      // Alice sees incoming video call and accepts
      await expect(aliceCallScreen).toBeVisible({ timeout: 10_000 });
      await expect(aliceCallScreen.getByText('Incoming video call')).toBeVisible();
      await aliceCallScreen.getByRole('button', { name: 'Accept' }).click();

      await expect(bobCallScreen).toHaveAttribute('data-call-phase', 'connected', { timeout: 15_000 });
      await expect(aliceCallScreen).toHaveAttribute('data-call-phase', 'connected', { timeout: 15_000 });

      // Verify mirrored PiP self-view and remote video element are visible
      await expect(bobCallScreen.getByTestId('call-local-pip')).toBeVisible();
      await expect(bobCallScreen.getByTestId('call-remote-video')).toBeVisible();
      await bob.page.waitForTimeout(1600);

      // Capture desktop full-screen video call screenshot
      await bob.page.screenshot({ path: `${AUDIT_DIR}/v7-video-call-desktop.png` });

      // End video call
      await bobCallScreen.getByRole('button', { name: 'End call' }).click();
      await expect(bobCallScreen).toBeHidden({ timeout: 5_000 });
      await expect(aliceCallScreen).toBeHidden({ timeout: 5_000 });

      // 3. Declined call: Alice calls Bob and Bob declines -> shows Declined card with "Tap to call back"
      await alice.page.getByRole('button', { name: 'Voice call', exact: true }).click();
      await expect(bobCallScreen).toBeVisible({ timeout: 10_000 });
      await bobCallScreen.getByRole('button', { name: 'Decline' }).click();
      await expect(bobCallScreen).toBeHidden({ timeout: 5_000 });
      await expect(aliceCallScreen).toBeHidden({ timeout: 5_000 });

      // Send a follow-up message after the calls
      await sendMessage(bob.page, 'Great catching up!');
      await expect(alice.page.getByTestId('message-scroll').getByText('Great catching up!')).toBeVisible({ timeout: 10_000 });

      // Verify all 3 call cards appear on Bob's chat timeline and persist across reload
      await expect(bob.page.getByTestId('call-history-card')).toHaveCount(3, { timeout: 10_000 });
      await bob.page.reload();
      await expect(bob.page.getByTestId('call-history-card')).toHaveCount(3, { timeout: 10_000 });
      await expect(bob.page.getByTestId('call-history-card').nth(0)).toContainText('Voice call');
      await expect(bob.page.getByTestId('call-history-card').nth(1)).toContainText('Video call');
      await expect(bob.page.getByTestId('call-history-card').nth(2)).toContainText('Declined');
      await expect(bob.page.getByTestId('call-history-card').nth(2)).toContainText('Tap to call back');

      // Capture in-chat call history screenshot on desktop
      await bob.page.screenshot({ path: `${AUDIT_DIR}/v7-call-history-chat.png` });

      // Clicking a call history card initiates a callback!
      await bob.page.getByTestId('call-history-card').nth(2).click();
      await expect(bobCallScreen).toBeVisible({ timeout: 10_000 });
      await bobCallScreen.getByRole('button', { name: 'End call' }).click();
      await expect(bobCallScreen).toBeHidden({ timeout: 5_000 });
    } finally {
      await alice.context.close();
      await bob.context.close();
    }
  });

  test('#hidden inbox search trigger works with mixed case, extra spaces, and #hidden <name> on mobile & desktop', async ({ browser }) => {
    const alice = await signupProfile(browser, uniqueName('hida'), { viewport: { width: 390, height: 844 } });
    const bob = await signupProfile(browser, uniqueName('hidb'), { viewport: { width: 1280, height: 800 } });

    try {
      await createAndAcceptInvite(alice, bob);

      // Hide Bob's chat from Alice's mobile inbox
      await alice.page.goto('/');
      await expect(alice.page.getByText(bob.username).first()).toBeVisible({ timeout: 10_000 });
      await alice.page.getByRole('button', { name: new RegExp(`Options for ${bob.username}`) }).click();
      await alice.page.getByRole('menuitem', { name: 'Hide chat' }).click();
      await expect(alice.page.getByText(bob.username).first()).toBeHidden();

      const search = alice.page.getByRole('textbox', { name: 'Search chats' });

      // Test 1: Mobile-style capitalized + space after hash: " #Hidden "
      await search.fill(' # Hidden ');
      await expect(alice.page.getByRole('toolbar', { name: 'Hidden chats' })).toBeVisible({ timeout: 5_000 });
      await expect(alice.page.getByText(bob.username).first()).toBeVisible();

      // Close hidden view
      await alice.page.getByRole('button', { name: 'Done' }).click();
      await expect(alice.page.getByText(bob.username).first()).toBeHidden();

      // Test 2: "#hidden <name>" opens hidden view and filters within hidden chats
      await search.fill(`#hidden ${bob.username.slice(0, 5)}`);
      await expect(alice.page.getByRole('toolbar', { name: 'Hidden chats' })).toBeVisible({ timeout: 5_000 });
      await expect(alice.page.getByText(bob.username).first()).toBeVisible();

      // Close hidden view again
      await alice.page.getByRole('button', { name: 'Done' }).click();
      await expect(alice.page.getByText(bob.username).first()).toBeHidden();

      // Test 3: Standard "#hidden"
      await search.fill('#hidden');
      await expect(alice.page.getByRole('toolbar', { name: 'Hidden chats' })).toBeVisible({ timeout: 5_000 });
      await expect(alice.page.getByText(bob.username).first()).toBeVisible();
    } finally {
      await alice.context.close();
      await bob.context.close();
    }
  });
});
