/**
 * End-to-end relay integration tests. These double as the technical
 * acceptance evidence for the spec:
 *  - encryption boundary: distinctive plaintext never appears in the database
 *  - accurate relay status across queued -> delivered and queued -> expired
 *  - atomic ack/expiry resolution, dedupe retries, permission scoping
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { rm } from 'node:fs/promises';
import { createHash, generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { io as socketConnect, type Socket } from 'socket.io-client';
import { createRelayServer, type RunningServer } from './app.ts';
import { loadConfig } from './config.ts';
import {
  generateAccountKeys,
  buildKeyBundle,
  deriveDirectionKey,
  encryptMessage,
  decryptMessage,
  importEcdhPublicKey,
  encryptMediaBytes,
  decryptMediaBytes,
  generateSenderKey,
  wrapSenderKeyForMember,
  unwrapSenderKeyFromMember,
  encryptGroupMessage,
  decryptGroupMessage,
  type PublicKeyBundle,
} from '@relayview/shared/crypto';
import { makeEnvelope, validateEnvelope, type Envelope } from '@relayview/shared/envelope';
import { newUuid, utf8Encode, utf8Decode } from '@relayview/shared/util';

const PG_DIR = './.pg-test';
let server: RunningServer;
let base: string;

// Short queue TTL for expiry tests — one hour is the minimum whole-hour
// interval postgres make_interval gives us cleanly, so expiry tests use
// direct SQL manipulation of expires_at instead of waiting.
beforeAll(async () => {
  await rm(PG_DIR, { recursive: true, force: true });
  const config = loadConfig({
    ...process.env,
    PGPORT: '5522',
    PG_DATA_DIR: PG_DIR,
    SWEEP_INTERVAL_SECONDS: '1',
    QUEUE_TTL_HOURS: '168',
    RATE_LIMIT_AUTH_PER_MINUTE: '100000',
    RATE_LIMIT_INVITES_PER_MINUTE: '100000',
    RATE_LIMIT_MESSAGES_PER_MINUTE: '100000',
    PORT: '0',
  });
  server = await createRelayServer(config);
  await new Promise<void>((resolve) => server.httpServer.listen(0, 'localhost', resolve));
  const addr = server.httpServer.address();
  if (typeof addr === 'object' && addr) base = `http://localhost:${addr.port}`;
  else throw new Error('no listen address');
}, 120_000);

afterAll(async () => {
  await server.stop();
  await rm(PG_DIR, { recursive: true, force: true });
}, 60_000);

/* ------------------------------------------------------------ */
/* helpers                                                      */
/* ------------------------------------------------------------ */

interface TestAccount {
  userId: string;
  username: string;
  cookie: string;
  keys: Awaited<ReturnType<typeof generateAccountKeys>>;
  bundle: PublicKeyBundle;
}

let nameCounter = 0;

async function api(
  path: string,
  opts: { method?: string; body?: unknown; cookie?: string } = {},
): Promise<{ status: number; json: Record<string, unknown> | null; setCookie: string | null }> {
  const res = await fetch(base + path, {
    method: opts.method ?? (opts.body ? 'POST' : 'GET'),
    headers: {
      'content-type': 'application/json',
      ...(opts.cookie ? { cookie: opts.cookie } : {}),
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let json: Record<string, unknown> | null = null;
  try {
    json = JSON.parse(text);
  } catch {
    // non-json
  }
  return { status: res.status, json, setCookie: res.headers.get('set-cookie') };
}

async function signup(username?: string): Promise<TestAccount> {
  const uname = username ?? `user${++nameCounter}`;
  const userId = newUuid();
  const keys = await generateAccountKeys();
  const bundle = await buildKeyBundle(userId, keys);
  const res = await api('/api/signup', { body: { userId, username: uname, password: 'password-123', keyBundle: bundle } });
  expect(res.status).toBe(200);
  const cookie = (res.setCookie ?? '').split(';')[0]!;
  return { userId, username: uname, cookie, keys, bundle };
}

async function befriend(a: TestAccount, b: TestAccount): Promise<string> {
  const invite = await api('/api/invites', { method: 'POST', cookie: a.cookie });
  expect(invite.status).toBe(200);
  const token = invite.json!['token'] as string;
  const accept = await api(`/api/invites/${token}/accept`, { method: 'POST', cookie: b.cookie });
  expect(accept.status).toBe(200);
  return accept.json!['chatId'] as string;
}

interface ChatCtx {
  chatId: string;
  envelope: Envelope;
  plaintext: string;
}

async function sendEncrypted(
  from: TestAccount,
  to: TestAccount,
  chatId: string,
  plaintext: string,
): Promise<ChatCtx> {
  const peerPub = await importEcdhPublicKey(to.bundle.ecdhPub);
  const dirKey = await deriveDirectionKey(from.keys.ecdh.privateKey, peerPub, chatId, from.userId, to.userId);
  const parts = { chatId, senderId: from.userId, messageId: newUuid(), clientSentAt: Date.now() };
  const { iv, ciphertext } = await encryptMessage(dirKey, parts, plaintext);
  const envelope = makeEnvelope({ ...parts, iv }, ciphertext);
  const res = await api(`/api/chats/${chatId}/messages`, { cookie: from.cookie, body: { envelope } });
  expect(res.status).toBe(200);
  return { chatId, envelope, plaintext };
}

/** Decrypt an envelope as the recipient would. */
async function decryptAs(recipient: TestAccount, sender: TestAccount, env: Envelope): Promise<string> {
  const senderPub = await importEcdhPublicKey(sender.bundle.ecdhPub);
  const dirKey = await deriveDirectionKey(
    recipient.keys.ecdh.privateKey,
    senderPub,
    env.chatId,
    env.senderId,
    recipient.userId,
  );
  return decryptMessage(dirKey, env);
}

function connectSocket(cookie: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = socketConnect(base, {
      extraHeaders: { cookie },
      transports: ['websocket'],
    });
    socket.on('connect', () => resolve(socket));
    socket.on('connect_error', reject);
    setTimeout(() => reject(new Error('socket connect timeout')), 5000);
  });
}

/* ------------------------------------------------------------ */
/* auth                                                         */
/* ------------------------------------------------------------ */

describe('accounts and auth', () => {
  it('signs up, logs in, reads /me, logs out', async () => {
    const acc = await signup();
    const me = await api('/api/me', { cookie: acc.cookie });
    expect(me.status).toBe(200);
    expect((me.json!['user'] as { username: string }).username).toBe(acc.username);

    const login = await api('/api/login', { body: { username: acc.username, password: 'password-123' } });
    expect(login.status).toBe(200);

    const badLogin = await api('/api/login', { body: { username: acc.username, password: 'wrong-password' } });
    expect(badLogin.status).toBe(401);

    const logout = await api('/api/logout', { method: 'POST', cookie: acc.cookie });
    expect(logout.status).toBe(200);
    const meAfter = await api('/api/me', { cookie: acc.cookie });
    expect(meAfter.status).toBe(401);
  });

  it('rejects invalid input and unsigned key bundles', async () => {
    const bad1 = await api('/api/signup', { body: { userId: newUuid(), username: 'UPPER CASE!', password: 'password-123' } });
    expect(bad1.status).toBe(400);
    const bad2 = await api('/api/signup', { body: { userId: newUuid(), username: 'validname', password: 'short' } });
    expect(bad2.status).toBe(400);

    const userId = newUuid();
    const keys = await generateAccountKeys();
    const bundle = await buildKeyBundle(userId, keys);
    const otherKeys = await generateAccountKeys();
    const otherBundle = await buildKeyBundle(newUuid(), otherKeys);
    const mixed = { ...bundle, ecdhPub: otherBundle.ecdhPub };
    const bad3 = await api('/api/signup', { body: { userId, username: 'keytamper', password: 'password-123', keyBundle: mixed } });
    expect(bad3.status).toBe(400);
  });

  it('rejects duplicate usernames', async () => {
    const acc = await signup();
    // a fresh, validly-signed bundle for a new account id — only the username collides
    const dupeId = newUuid();
    const dupeKeys = await generateAccountKeys();
    const dupeBundle = await buildKeyBundle(dupeId, dupeKeys);
    const dupe = await api('/api/signup', {
      body: { userId: dupeId, username: acc.username, password: 'password-123', keyBundle: dupeBundle },
    });
    expect(dupe.status).toBe(409);
  });
});

/* ------------------------------------------------------------ */
/* account management                                           */
/* ------------------------------------------------------------ */

describe('account management', () => {
  it('changes the username and propagates it to peers', async () => {
    const alice = await signup();
    const bob = await signup();
    await befriend(alice, bob);

    const renamed = await api('/api/me/username', {
      method: 'PATCH',
      cookie: alice.cookie,
      body: { username: `${alice.username}_renamed` },
    });
    expect(renamed.status).toBe(200);
    expect((renamed.json!['user'] as { username: string }).username).toBe(`${alice.username}_renamed`);

    // the new name is what the peer sees in their chat summary
    const bobChats = await api('/api/chats', { cookie: bob.cookie });
    const peer = (bobChats.json!['chats'] as { peer: { username: string } }[])[0]!.peer;
    expect(peer.username).toBe(`${alice.username}_renamed`);

    // and login works under the new name only
    const oldLogin = await api('/api/login', { body: { username: alice.username, password: 'password-123' } });
    expect(oldLogin.status).toBe(401);
    const newLogin = await api('/api/login', { body: { username: `${alice.username}_renamed`, password: 'password-123' } });
    expect(newLogin.status).toBe(200);
  });

  it('rejects invalid, taken, and unauthenticated username changes', async () => {
    const alice = await signup();
    const bob = await signup();

    const taken = await api('/api/me/username', { method: 'PATCH', cookie: alice.cookie, body: { username: bob.username } });
    expect(taken.status).toBe(409);

    const invalid = await api('/api/me/username', { method: 'PATCH', cookie: alice.cookie, body: { username: 'NO WAY!' } });
    expect(invalid.status).toBe(400);

    const unauthenticated = await api('/api/me/username', { method: 'PATCH', body: { username: 'whatever' } });
    expect(unauthenticated.status).toBe(401);
  });

  it('changes the password, keeps the current session, kills other sessions', async () => {
    const alice = await signup();

    // a second session for the same account
    const second = await api('/api/login', { body: { username: alice.username, password: 'password-123' } });
    expect(second.status).toBe(200);
    const secondCookie = (second.setCookie ?? '').split(';')[0]!;

    const wrongCurrent = await api('/api/me/password', {
      cookie: alice.cookie,
      body: { currentPassword: 'nope-nope', newPassword: 'new-password-456' },
    });
    expect(wrongCurrent.status).toBe(403);

    const tooShort = await api('/api/me/password', {
      cookie: alice.cookie,
      body: { currentPassword: 'password-123', newPassword: 'short' },
    });
    expect(tooShort.status).toBe(400);

    const changed = await api('/api/me/password', {
      cookie: alice.cookie,
      body: { currentPassword: 'password-123', newPassword: 'new-password-456' },
    });
    expect(changed.status).toBe(200);

    // the session that changed it survives; the other one is invalidated
    expect((await api('/api/me', { cookie: alice.cookie })).status).toBe(200);
    expect((await api('/api/me', { cookie: secondCookie })).status).toBe(401);

    // old password is dead, new password works
    expect((await api('/api/login', { body: { username: alice.username, password: 'password-123' } })).status).toBe(401);
    expect((await api('/api/login', { body: { username: alice.username, password: 'new-password-456' } })).status).toBe(200);
  });

  it('deletes the account and everything tied to it', async () => {
    const alice = await signup();
    const bob = await signup();
    const chatId = await befriend(alice, bob);

    // a queued ciphertext + a terminal status record involving both accounts
    await sendEncrypted(alice, bob, chatId, 'delete-cleanup-check');
    const pendingBefore = await api('/api/messages/pending', { cookie: bob.cookie });
    expect((pendingBefore.json!['messages'] as unknown[]).length).toBe(1);

    // wrong password refuses deletion
    const wrong = await api('/api/me', { method: 'DELETE', cookie: alice.cookie, body: { password: 'nope-nope' } });
    expect(wrong.status).toBe(403);

    const del = await api('/api/me', { method: 'DELETE', cookie: alice.cookie, body: { password: 'password-123' } });
    expect(del.status).toBe(200);

    // the session is dead with the account
    expect((await api('/api/me', { cookie: alice.cookie })).status).toBe(401);
    expect((await api('/api/login', { body: { username: alice.username, password: 'password-123' } })).status).toBe(401);

    // the peer no longer sees the conversation, and the queue copy is gone
    const bobChats = await api('/api/chats', { cookie: bob.cookie });
    expect((bobChats.json!['chats'] as unknown[]).length).toBe(0);
    const pendingAfter = await api('/api/messages/pending', { cookie: bob.cookie });
    expect((pendingAfter.json!['messages'] as unknown[]).length).toBe(0);

    // the username is free again
    const recycled = await signup(alice.username);
    expect(recycled.username).toBe(alice.username);
  });

  it('nulls the used_by reference on invites the deleted account accepted', async () => {
    const alice = await signup();
    const bob = await signup();
    const invite = await api('/api/invites', { method: 'POST', cookie: alice.cookie });
    const token = invite.json!['token'] as string;
    const accept = await api(`/api/invites/${token}/accept`, { method: 'POST', cookie: bob.cookie });
    expect(accept.status).toBe(200);

    // bob accepted alice's invite, then deletes his account — deletion must
    // not trip the invites.used_by foreign key
    const del = await api('/api/me', { method: 'DELETE', cookie: bob.cookie, body: { password: 'password-123' } });
    expect(del.status).toBe(200);
  });
});

/* ------------------------------------------------------------ */
/* invites                                                      */
/* ------------------------------------------------------------ */

describe('invites', () => {
  it('previews, accepts once, and rejects reuse', async () => {
    const a = await signup();
    const b = await signup();
    const invite = await api('/api/invites', { method: 'POST', cookie: a.cookie });
    const token = invite.json!['token'] as string;

    const preview = await api(`/api/invites/${token}`, { cookie: b.cookie });
    expect(preview.status).toBe(200);
    expect(preview.json!['inviterUsername']).toBe(a.username);

    const accept = await api(`/api/invites/${token}/accept`, { method: 'POST', cookie: b.cookie });
    expect(accept.status).toBe(200);

    const reuse = await api(`/api/invites/${token}/accept`, { method: 'POST', cookie: b.cookie });
    expect(reuse.status).toBe(404);

    // both sides see the chat
    const chatsA = await api('/api/chats', { cookie: a.cookie });
    const chatsB = await api('/api/chats', { cookie: b.cookie });
    expect((chatsA.json!['chats'] as unknown[]).length).toBe(1);
    expect((chatsB.json!['chats'] as unknown[]).length).toBe(1);
  });

  it('rejects accepting your own invite and unknown tokens', async () => {
    const a = await signup();
    const invite = await api('/api/invites', { method: 'POST', cookie: a.cookie });
    const token = invite.json!['token'] as string;
    const own = await api(`/api/invites/${token}/accept`, { method: 'POST', cookie: a.cookie });
    expect(own.status).toBe(400);
    const unknown = await api('/api/invites/nonexistent-token/accept', { method: 'POST', cookie: a.cookie });
    expect(unknown.status).toBe(404);
  });
});

/* ------------------------------------------------------------ */
/* encrypted messaging lifecycle                                */
/* ------------------------------------------------------------ */

describe('encrypted message lifecycle', () => {
  it('delivers an offline message end-to-end and never stores plaintext', async () => {
    const alice = await signup();
    const bob = await signup();
    const chatId = await befriend(alice, bob);

    const DISTINCTIVE = 'zqxjkv-distinctive-test-phrase-9042';
    const sent = await sendEncrypted(alice, bob, chatId, DISTINCTIVE);

    // --- encryption boundary: scan the raw database for the plaintext ---
    const scan = await server.db.pool.query(
      `SELECT count(*)::int AS n FROM queue_messages WHERE envelope::text ILIKE '%' || $1 || '%'`,
      [DISTINCTIVE],
    );
    expect(scan.rows[0]!['n']).toBe(0);
    const scanStatus = await server.db.pool.query(
      `SELECT count(*)::int AS n FROM message_status WHERE state::text ILIKE '%' || $1 || '%'`,
      [DISTINCTIVE],
    );
    expect(scanStatus.rows[0]!['n']).toBe(0);

    // --- while queued: sender sees queued state with a deadline ---
    const queuedStatus = await api(`/api/messages/${sent.envelope.messageId}/relay-status`, { cookie: alice.cookie });
    expect(queuedStatus.status).toBe(200);
    expect(queuedStatus.json!['state']).toBe('queued');
    expect(queuedStatus.json!['queueDeadline']).toBeTruthy();

    // --- recipient catches up, decrypts, acknowledges ---
    const pending = await api('/api/messages/pending', { cookie: bob.cookie });
    expect(pending.status).toBe(200);
    const messages = pending.json!['messages'] as { envelope: Envelope }[];
    expect(messages.length).toBe(1);
    const plaintext = await decryptAs(bob, alice, messages[0]!.envelope);
    expect(plaintext).toBe(DISTINCTIVE);

    const ack = await api('/api/messages/ack', { cookie: bob.cookie, body: { messageId: sent.envelope.messageId } });
    expect(ack.status).toBe(200);
    expect(ack.json!['state']).toBe('delivered');

    // --- queue copy cleared, terminal state visible to sender ---
    const queueRow = await server.db.pool.query('SELECT count(*)::int AS n FROM queue_messages WHERE message_id = $1', [
      sent.envelope.messageId,
    ]);
    expect(queueRow.rows[0]!['n']).toBe(0);

    const delivered = await api(`/api/messages/${sent.envelope.messageId}/relay-status`, { cookie: alice.cookie });
    expect(delivered.status).toBe(200);
    expect(delivered.json!['state']).toBe('delivered');
    expect(delivered.json!['clearedAt']).toBeTruthy();
    expect(delivered.json!['recipientSavedAt']).toBeTruthy();

    // --- duplicate ack is idempotent, not an error ---
    const ack2 = await api('/api/messages/ack', { cookie: bob.cookie, body: { messageId: sent.envelope.messageId } });
    expect(ack2.status).toBe(200);
  });

  it('deduplicates send retries with the same id and envelope, rejects conflicting reuse', async () => {
    const alice = await signup();
    const bob = await signup();
    const chatId = await befriend(alice, bob);
    const sent = await sendEncrypted(alice, bob, chatId, 'retry-test');

    // exact retry
    const retry = await api(`/api/chats/${chatId}/messages`, { cookie: alice.cookie, body: { envelope: sent.envelope } });
    expect(retry.status).toBe(200);
    expect(retry.json!['deduplicated']).toBe(true);

    // still exactly one row and one pending delivery
    const count = await server.db.pool.query('SELECT count(*)::int AS n FROM queue_messages WHERE message_id = $1', [
      sent.envelope.messageId,
    ]);
    expect(count.rows[0]!['n']).toBe(1);

    // same id but different ciphertext must be rejected
    const forged = { ...sent.envelope, ct: sent.envelope.ct.slice(0, -4) + 'AAAA' };
    const conflict = await api(`/api/chats/${chatId}/messages`, { cookie: alice.cookie, body: { envelope: forged } });
    expect(conflict.status).toBe(409);
  });

  it('rejects envelopes that fail structural validation', async () => {
    const alice = await signup();
    const bob = await signup();
    const chatId = await befriend(alice, bob);
    const sent = await sendEncrypted(alice, bob, chatId, 'structural');
    const badVersion = await api(`/api/chats/${chatId}/messages`, {
      cookie: alice.cookie,
      body: { envelope: { ...sent.envelope, v: 99 } },
    });
    expect(badVersion.status).toBe(400);
  });

  it('enforces sender/session binding and conversation membership', async () => {
    const alice = await signup();
    const bob = await signup();
    const outsider = await signup();
    const chatId = await befriend(alice, bob);
    const sent = await sendEncrypted(alice, bob, chatId, 'binding');

    // outsider cannot post into the conversation
    const outsiderSend = await api(`/api/chats/${chatId}/messages`, {
      cookie: outsider.cookie,
      body: { envelope: sent.envelope },
    });
    expect(outsiderSend.status).toBe(404);

    // cannot claim someone else as the sender
    const forged = { ...sent.envelope, senderId: bob.userId };
    const wrongSender = await api(`/api/chats/${chatId}/messages`, {
      cookie: alice.cookie,
      body: { envelope: forged },
    });
    expect(wrongSender.status).toBe(403);

    // outsider cannot read anything
    const outsiderStatus = await api(`/api/messages/${sent.envelope.messageId}/relay-status`, { cookie: outsider.cookie });
    expect(outsiderStatus.status).toBe(404);
  });
});

/* ------------------------------------------------------------ */
/* relay status permissions                                     */
/* ------------------------------------------------------------ */

describe('relay status scoping', () => {
  it('is visible only to the sender — not the recipient, not outsiders', async () => {
    const alice = await signup();
    const bob = await signup();
    const outsider = await signup();
    const chatId = await befriend(alice, bob);
    const sent = await sendEncrypted(alice, bob, chatId, 'scoping');

    const asSender = await api(`/api/messages/${sent.envelope.messageId}/relay-status`, { cookie: alice.cookie });
    expect(asSender.status).toBe(200);
    const asRecipient = await api(`/api/messages/${sent.envelope.messageId}/relay-status`, { cookie: bob.cookie });
    expect(asRecipient.status).toBe(404);
    const asOutsider = await api(`/api/messages/${sent.envelope.messageId}/relay-status`, { cookie: outsider.cookie });
    expect(asOutsider.status).toBe(404);
  });

  it('returns 404 for unknown messages (client renders Unavailable)', async () => {
    const alice = await signup();
    const res = await api(`/api/messages/${newUuid()}/relay-status`, { cookie: alice.cookie });
    expect(res.status).toBe(404);
  });
});

/* ------------------------------------------------------------ */
/* expiry semantics                                             */
/* ------------------------------------------------------------ */

describe('queue expiry', () => {
  it('expires overdue messages via the sweep and keeps a terminal record', async () => {
    const alice = await signup();
    const bob = await signup();
    const chatId = await befriend(alice, bob);
    const sent = await sendEncrypted(alice, bob, chatId, 'will-expire');

    // force the deadline into the past; the 1s sweep should resolve it
    await server.db.pool.query('UPDATE queue_messages SET expires_at = now() - interval \'1 minute\' WHERE message_id = $1', [
      sent.envelope.messageId,
    ]);
    await new Promise((r) => setTimeout(r, 3500));

    const status = await api(`/api/messages/${sent.envelope.messageId}/relay-status`, { cookie: alice.cookie });
    expect(status.status).toBe(200);
    expect(status.json!['state']).toBe('expired');
    expect(status.json!['clearedAt']).toBeTruthy();
    expect(status.json!['recipientSavedAt']).toBeNull();

    // ciphertext physically gone from the queue
    const count = await server.db.pool.query('SELECT count(*)::int AS n FROM queue_messages WHERE message_id = $1', [
      sent.envelope.messageId,
    ]);
    expect(count.rows[0]!['n']).toBe(0);
  }, 15_000);

  it('a late acknowledgement cannot flip an expired outcome', async () => {
    const alice = await signup();
    const bob = await signup();
    const chatId = await befriend(alice, bob);
    const sent = await sendEncrypted(alice, bob, chatId, 'late-ack');

    await server.db.pool.query('UPDATE queue_messages SET expires_at = now() - interval \'1 minute\' WHERE message_id = $1', [
      sent.envelope.messageId,
    ]);
    // recipient acks after the deadline — must resolve as expired, not delivered
    const ack = await api('/api/messages/ack', { cookie: bob.cookie, body: { messageId: sent.envelope.messageId } });
    expect(ack.status).toBe(200);
    expect(ack.json!['state']).toBe('expired');

    const status = await api(`/api/messages/${sent.envelope.messageId}/relay-status`, { cookie: alice.cookie });
    expect(status.json!['state']).toBe('expired');
  });

  it('expired messages are never handed to the recipient as pending', async () => {
    const alice = await signup();
    const bob = await signup();
    const chatId = await befriend(alice, bob);
    const sent = await sendEncrypted(alice, bob, chatId, 'never-delivered');
    await server.db.pool.query('UPDATE queue_messages SET expires_at = now() - interval \'1 minute\' WHERE message_id = $1', [
      sent.envelope.messageId,
    ]);
    const pending = await api('/api/messages/pending', { cookie: bob.cookie });
    const ids = (pending.json!['messages'] as { envelope: Envelope }[]).map((m) => m.envelope.messageId);
    expect(ids).not.toContain(sent.envelope.messageId);
  });
});

/* ------------------------------------------------------------ */
/* realtime delivery                                            */
/* ------------------------------------------------------------ */

describe('realtime delivery', () => {
  it('pushes messages to a live recipient and status events to the sender', async () => {
    const alice = await signup();
    const bob = await signup();
    const chatId = await befriend(alice, bob);

    const bobSocket = await connectSocket(bob.cookie);
    const aliceSocket = await connectSocket(alice.cookie);
    try {
      const received = new Promise<Envelope>((resolve) => {
        bobSocket.on('message:new', (payload: { envelope: Envelope }) => resolve(payload.envelope));
      });
      const statusEvent = new Promise<{ state: string }>((resolve) => {
        aliceSocket.on('message:status', (payload: { state: string }) => resolve(payload));
      });

      const sent = await sendEncrypted(alice, bob, chatId, 'live-push');
      const wireEnv = await received;
      expect(wireEnv.messageId).toBe(sent.envelope.messageId);
      // decryptability over the wire
      expect(await decryptAs(bob, alice, wireEnv)).toBe('live-push');

      const ack = await api('/api/messages/ack', { cookie: bob.cookie, body: { messageId: wireEnv.messageId } });
      expect(ack.status).toBe(200);
      const evt = await statusEvent;
      expect(evt.state).toBe('delivered');
    } finally {
      bobSocket.close();
      aliceSocket.close();
    }
  });

  it('rejects socket connections without a valid session', async () => {
    await expect(connectSocket('rv_session=invalid-token')).rejects.toThrow();
  });
});

/* ------------------------------------------------------------ */
/* key bundle rotation                                          */
/* ------------------------------------------------------------ */

describe('key bundles', () => {
  it('accepts a valid replacement and rejects invalid ones', async () => {
    const alice = await signup();
    const newKeys = await generateAccountKeys();
    const newBundle = await buildKeyBundle(alice.userId, newKeys);
    const ok = await api('/api/keys', { cookie: alice.cookie, body: { keyBundle: newBundle } });
    expect(ok.status).toBe(200);

    // the chat listing now serves the fresh bundle
    const bob = await signup();
    const chatId = await befriend(alice, bob);
    void chatId;
    const chats = await api('/api/chats', { cookie: bob.cookie });
    const chatList = chats.json!['chats'] as { peerKeyBundle: PublicKeyBundle }[];
    expect(chatList[0]!.peerKeyBundle.bindingSig).toBe(newBundle.bindingSig);

    // rejecting a bundle signed for someone else
    const evilKeys = await generateAccountKeys();
    const evilBundle = await buildKeyBundle(bob.userId, evilKeys);
    const bad = await api('/api/keys', { cookie: alice.cookie, body: { keyBundle: evilBundle } });
    expect(bad.status).toBe(400);
  });
});

/* ------------------------------------------------------------ */
/* envelope shape validation helper                             */
/* ------------------------------------------------------------ */

describe('server-side structural validation', () => {
  it('validateEnvelope accepts what the server accepts', async () => {
    const alice = await signup();
    const bob = await signup();
    const chatId = await befriend(alice, bob);
    const sent = await sendEncrypted(alice, bob, chatId, 'validation-consistency');
    const parsed = validateEnvelope(sent.envelope);
    expect(parsed.ok).toBe(true);
  });
});

describe('username-based chat creation', () => {
  it('creates a chat by exact username, idempotently, with validation', async () => {
    const a = await signup();
    const b = await signup();

    const created = await api('/api/chats', { method: 'POST', body: { username: b.username }, cookie: a.cookie });
    expect(created.status).toBe(201);
    const chat = created.json!['chat'] as { chatId: string; peer: { username: string }; peerKeyBundle: unknown };
    expect(chat.peer.username).toBe(b.username);
    expect(chat.peerKeyBundle).toBeTruthy();

    // the chat is visible to BOTH sides
    const bList = await api('/api/chats', { cookie: b.cookie });
    expect((bList.json!['chats'] as unknown[]).length).toBe(1);

    // re-adding returns the same conversation — no duplicates
    const again = await api('/api/chats', { method: 'POST', body: { username: b.username }, cookie: a.cookie });
    expect(again.status).toBe(201);
    expect((again.json!['chat'] as { chatId: string }).chatId).toBe(chat.chatId);
    const aList = await api('/api/chats', { cookie: a.cookie });
    expect((aList.json!['chats'] as unknown[]).length).toBe(1);

    // validation: unknown user, self, casing is normalized
    expect((await api('/api/chats', { method: 'POST', body: { username: 'no_such_user' }, cookie: a.cookie })).status).toBe(404);
    expect((await api('/api/chats', { method: 'POST', body: { username: a.username }, cookie: a.cookie })).status).toBe(400);
    const upper = await api('/api/chats', { method: 'POST', body: { username: b.username.toUpperCase() }, cookie: a.cookie });
    expect(upper.status).toBe(201);

    // unauthenticated rejected
    expect((await api('/api/chats', { method: 'POST', body: { username: b.username } })).status).toBe(401);
  });
});

describe('encrypted media blobs', () => {
  it('stores opaque ciphertext, allows chat participants to download, blocks outsiders', async () => {
    const alice = await signup();
    const bob = await signup();
    const outsider = await signup();
    const chatId = await befriend(alice, bob);

    const secretText = 'TOP_SECRET_PDF_CONTENT_991188';
    const enc = await encryptMediaBytes(utf8Encode(secretText));

    const up = await fetch(`${base}/api/media`, {
      method: 'POST',
      headers: {
        cookie: alice.cookie,
        'content-type': 'application/octet-stream',
        'x-chat-id': chatId,
      },
      body: enc.ciphertext as BodyInit,
    });
    expect(up.status).toBe(201);
    const { mediaId } = (await up.json()) as { mediaId: string };

    // DB stores ciphertext only — plaintext never appears
    const dbRow = await server.db.pool.query<{ ciphertext: Buffer }>('SELECT ciphertext FROM media_blobs WHERE id = $1', [
      mediaId,
    ]);
    expect(dbRow.rows[0]!.ciphertext.toString('utf8')).not.toContain(secretText);

    // Bob (participant) can download and decrypt
    const dl = await fetch(`${base}/api/media/${mediaId}`, { headers: { cookie: bob.cookie } });
    expect(dl.status).toBe(200);
    const bytes = new Uint8Array(await dl.arrayBuffer());
    const decrypted = await decryptMediaBytes(bytes, enc.keyB64, enc.ivB64, enc.sha256B64);
    expect(utf8Decode(decrypted)).toBe(secretText);

    // Outsider gets 404
    const denied = await fetch(`${base}/api/media/${mediaId}`, { headers: { cookie: outsider.cookie } });
    expect(denied.status).toBe(404);

    const listenPath = `/api/media/${mediaId}/listen`;
    expect((await api(listenPath, { cookie: alice.cookie })).json).toEqual({ listened: false });
    expect((await api(listenPath, { cookie: bob.cookie })).json).toEqual({ listened: false });
    expect((await api(listenPath, { cookie: outsider.cookie })).status).toBe(404);
    for (const account of [alice, outsider]) {
      expect((await api(listenPath, { cookie: account.cookie, method: 'POST' })).status).toBe(404);
    }

    const receipts = await Promise.all([1, 2].map(() => api(listenPath, { cookie: bob.cookie, method: 'POST' })));
    for (const receipt of receipts) expect(receipt.json).toEqual({ listened: true });
    expect((await api(listenPath, { cookie: alice.cookie })).json).toEqual({ listened: true });
    expect((await api(listenPath, { cookie: bob.cookie })).json).toEqual({ listened: true });
  });
});

describe('encrypted group chats (Sender Keys)', () => {
  it('creates a group, distributes wrapped sender keys, delivers E2EE messages, and blocks outsiders', async () => {
    const alice = await signup();
    const bob = await signup();
    const carol = await signup();
    const outsider = await signup();

    const created = await api('/api/groups', {
      method: 'POST',
      cookie: alice.cookie,
      body: { name: 'Project Team', memberUsernames: [bob.username, carol.username] },
    });
    expect(created.status).toBe(201);
    const group = created.json!['group'] as { groupId: string; name: string; members: { user: { id: string }; keyBundle: PublicKeyBundle }[] };
    expect(group.members.length).toBe(3);

    // Alice generates a Sender Key and wraps it pairwise for Bob and Carol
    const aliceSenderKey = generateSenderKey();
    const bobPub = await importEcdhPublicKey(bob.bundle.ecdhPub);
    const carolPub = await importEcdhPublicKey(carol.bundle.ecdhPub);
    const wrappedForBob = await wrapSenderKeyForMember(alice.keys.ecdh.privateKey, bobPub, group.groupId, alice.userId, bob.userId, aliceSenderKey);
    const wrappedForCarol = await wrapSenderKeyForMember(alice.keys.ecdh.privateKey, carolPub, group.groupId, alice.userId, carol.userId, aliceSenderKey);

    const uploadKeys = await api(`/api/groups/${group.groupId}/keys`, {
      method: 'POST',
      cookie: alice.cookie,
      body: {
        keys: [
          { recipientId: bob.userId, keyVersion: 1, ...wrappedForBob },
          { recipientId: carol.userId, keyVersion: 1, ...wrappedForCarol },
        ],
      },
    });
    expect(uploadKeys.status).toBe(200);

    // Alice encrypts one message with her Sender Key and sends it
    const secret = 'GROUP_SECRET_PLAINTEXT_42';
    const parts = { chatId: group.groupId, senderId: alice.userId, messageId: newUuid(), clientSentAt: Date.now() };
    const { iv, ciphertext } = await encryptGroupMessage(aliceSenderKey, parts, secret);
    const env = makeEnvelope({ ...parts, iv }, ciphertext);

    const sendRes = await api(`/api/groups/${group.groupId}/messages`, {
      method: 'POST',
      cookie: alice.cookie,
      body: { envelope: env, keyVersion: 1 },
    });
    expect(sendRes.status).toBe(200);

    // DB contains only ciphertext
    const rawDb = await server.db.pool.query('SELECT envelope::text AS e FROM group_queue_messages WHERE message_id = $1', [env.messageId]);
    expect(rawDb.rows.length).toBe(2);
    for (const r of rawDb.rows) expect(r['e']).not.toContain(secret);

    // Bob fetches wrapped keys + pending messages, unwraps, decrypts, and acks
    const bobKeys = await api(`/api/groups/${group.groupId}/keys`, { cookie: bob.cookie });
    expect(bobKeys.status).toBe(200);
    const keyEntry = (bobKeys.json!['keys'] as { ivB64: string; ctB64: string }[])[0]!;
    const alicePub = await importEcdhPublicKey(alice.bundle.ecdhPub);
    const unwrapped = await unwrapSenderKeyFromMember(bob.keys.ecdh.privateKey, alicePub, group.groupId, alice.userId, bob.userId, keyEntry);

    const pending = await api('/api/groups/messages/pending', { cookie: bob.cookie });
    const msg = (pending.json!['messages'] as { envelope: Envelope }[]).find((m) => m.envelope.messageId === env.messageId)!;
    expect(await decryptGroupMessage(unwrapped, msg.envelope)).toBe(secret);

    const ack = await api('/api/groups/messages/ack', { method: 'POST', cookie: bob.cookie, body: { messageId: env.messageId } });
    expect(ack.status).toBe(200);

    // Outsider cannot read keys or post messages
    expect((await api(`/api/groups/${group.groupId}/keys`, { cookie: outsider.cookie })).status).toBe(404);
    expect((await api(`/api/groups/${group.groupId}/messages`, { method: 'POST', cookie: outsider.cookie, body: { envelope: env, keyVersion: 1 } })).status).toBe(404);

    // Carol leaves
    expect((await api(`/api/groups/${group.groupId}/members/me`, { method: 'DELETE', cookie: carol.cookie })).status).toBe(200);
  });
});

describe('realtime presence, typing, read receipts, WebRTC signaling & LAN info', () => {
  it('delivers typing, read receipts, WebRTC offer/answer, and network-info', async () => {
    const alice = await signup();
    const bob = await signup();
    const chatId = await befriend(alice, bob);

    const net = await api('/api/network-info', { cookie: alice.cookie });
    expect(net.status).toBe(200);
    expect(Array.isArray(net.json!['lanIps'])).toBe(true);

    const bobSocket = await connectSocket(bob.cookie);
    const aliceSocket = await connectSocket(alice.cookie);
    try {
      const typingP = new Promise<{ typing: boolean; userId: string }>((resolve) => {
        bobSocket.on('typing:update', resolve);
      });
      aliceSocket.emit('typing:start', { chatId, isGroup: false });
      const typingEvt = await typingP;
      expect(typingEvt.typing).toBe(true);
      expect(typingEvt.userId).toBe(alice.userId);

      const sent = await sendEncrypted(alice, bob, chatId, 'Read receipt test');
      const mid = sent.envelope.messageId;
      const ack = await api('/api/messages/ack', { cookie: bob.cookie, body: { messageId: mid } });
      expect(ack.status).toBe(200);
      const readP = new Promise<{ chatId: string; messageIds: string[]; readAt: string }>((resolve) => {
        aliceSocket.on('chat:read', resolve);
      });
      bobSocket.emit('chat:read', { chatId, messageIds: [mid] });
      const readEvt = await readP;
      expect(readEvt.messageIds).toEqual([mid]);
      const receipts = await api(`/api/chats/${chatId}/read-receipts`, { cookie: alice.cookie });
      expect(receipts.json?.['receipts']).toEqual([{ messageId: mid, readAt: readEvt.readAt }]);

      const offerP = new Promise<{ callId: string; fromUserId: string; kind: string }>((resolve) => {
        bobSocket.on('call:offer', resolve);
      });
      const callId = newUuid();
      aliceSocket.emit('call:offer', {
        callId,
        chatId,
        toUserId: bob.userId,
        kind: 'video',
        sdp: { type: 'offer', sdp: 'v=0' },
      });
      const offerEvt = await offerP;
      expect(offerEvt.callId).toBe(callId);
      expect(offerEvt.fromUserId).toBe(alice.userId);
      expect(offerEvt.kind).toBe('video');
    } finally {
      bobSocket.close();
      aliceSocket.close();
    }
  });
});


async function buildEnvelope(
  from: TestAccount,
  to: TestAccount,
  chatId: string,
  plaintext: string,
): Promise<Envelope> {
  const peerPub = await importEcdhPublicKey(to.bundle.ecdhPub);
  const key = await deriveDirectionKey(from.keys.ecdh.privateKey, peerPub, chatId, from.userId, to.userId);
  const parts = { chatId, senderId: from.userId, messageId: newUuid(), clientSentAt: Date.now() };
  const { iv, ciphertext } = await encryptMessage(key, parts, plaintext);
  return makeEnvelope({ ...parts, iv }, ciphertext);
}

describe('Feature upgrades: recovery keys, time-locks, privacy, blocking, sessions & WebAuthn', () => {
  it('issues recovery keys on signup, allows one-time account recovery, and regenerates keys', async () => {
    const userId = newUuid();
    const uname = `rec_${++nameCounter}`;
    const keys = await generateAccountKeys();
    const bundle = await buildKeyBundle(userId, keys);

    const up = await api('/api/signup', {
      body: { userId, username: uname, password: 'initial-password', keyBundle: bundle },
    });
    expect(up.status).toBe(200);
    const recoveryKeys = up.json?.['recoveryKeys'] as string[];
    expect(Array.isArray(recoveryKeys)).toBe(true);
    expect(recoveryKeys.length).toBe(8);
    expect(recoveryKeys[0]).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);

    // Wrong recovery key is rejected
    const bad = await api('/api/recover', {
      body: { username: uname, recoveryKey: 'AAAA-BBBB-CCCC-DDDD', newPassword: 'new-password-123' },
    });
    expect(bad.status).toBe(401);

    // Valid recovery key resets password and consumes key
    const ok = await api('/api/recover', {
      body: { username: uname, recoveryKey: recoveryKeys[0], newPassword: 'new-password-123' },
    });
    expect(ok.status).toBe(200);
    expect(ok.json?.['remainingKeys']).toBe(7);
    const recoveredCookie = (ok.setCookie ?? '').split(';')[0]!;

    // Reusing the same recovery key is rejected
    const reuse = await api('/api/recover', {
      body: { username: uname, recoveryKey: recoveryKeys[0], newPassword: 'another-password' },
    });
    expect(reuse.status).toBe(401);

    // Login with new password works
    const login = await api('/api/login', {
      body: { username: uname, password: 'new-password-123' },
    });
    expect(login.status).toBe(200);

    // Regenerating keys invalidates old keys and issues 8 fresh ones
    const regen = await api('/api/me/recovery-keys/regenerate', {
      cookie: recoveredCookie,
      body: { password: 'new-password-123' },
    });
    expect(regen.status).toBe(200);
    const newKeys = regen.json?.['recoveryKeys'] as string[];
    expect(newKeys.length).toBe(8);

    const oldKeyAfterRegen = await api('/api/recover', {
      body: { username: uname, recoveryKey: recoveryKeys[1], newPassword: 'password-999' },
    });
    expect(oldKeyAfterRegen.status).toBe(401);
  });

  it('enforces time-locked messaging unlock_at, real-time open notification, and expiry notification', async () => {
    const alice = await signup();
    const bob = await signup();
    const chatId = await befriend(alice, bob);

    const aliceSocket: Socket = socketConnect(base, {
      extraHeaders: { cookie: alice.cookie },
      transports: ['websocket'],
    });
    await new Promise<void>((resolve) => aliceSocket.once('connect', () => resolve()));

    try {
      // 1. Future time-lock: recipient cannot open before unlock_at and does not receive ciphertext
      const futureEnv = await buildEnvelope(alice, bob, chatId, 'Future secret');
      const unlockFuture = new Date(Date.now() + 60_000).toISOString();
      const createdFuture = await api(`/api/chats/${chatId}/timelock`, {
        cookie: alice.cookie,
        body: { envelope: futureEnv, unlockAt: unlockFuture },
      });
      expect(createdFuture.status).toBe(201);

      const bobList = await api(`/api/timelocks?chatId=${chatId}`, { cookie: bob.cookie });
      expect(bobList.status).toBe(200);
      const bobItem = (bobList.json?.['timeLocks'] as Array<Record<string, unknown>>).find(
        (t) => t['messageId'] === futureEnv.messageId,
      );
      expect(bobItem?.['state']).toBe('locked');
      expect(bobItem?.['envelope']).toBeUndefined();

      const earlyOpen = await api(`/api/timelocks/${futureEnv.messageId}/open`, {
        method: 'POST',
        cookie: bob.cookie,
        body: {},
      });
      expect(earlyOpen.status).toBe(403);
      expect(earlyOpen.json?.['error']).toBe('still_locked');

      // 2. Unlocked time-lock: opening returns envelope & immediately notifies sender via Socket.IO
      const openEnv = await buildEnvelope(alice, bob, chatId, 'Open me now');
      const unlockPast = new Date(Date.now() - 5_000).toISOString();
      const createdOpen = await api(`/api/chats/${chatId}/timelock`, {
        cookie: alice.cookie,
        body: { envelope: openEnv, unlockAt: unlockPast },
      });
      expect(createdOpen.status).toBe(201);

      const openedEvtP = new Promise<{ messageId: string; event: string; openedAt: string }>((resolve) => {
        aliceSocket.on('timelock:update', (evt) => {
          if (evt.messageId === openEnv.messageId && evt.event === 'opened') resolve(evt);
        });
      });

      const opened = await api(`/api/timelocks/${openEnv.messageId}/open`, {
        method: 'POST',
        cookie: bob.cookie,
        body: {},
      });
      expect(opened.status).toBe(200);
      expect((opened.json?.['envelope'] as Envelope)?.messageId).toBe(openEnv.messageId);
      const openedEvt = await openedEvtP;
      expect(openedEvt.event).toBe('opened');
      expect(typeof openedEvt.openedAt).toBe('string');

      // 3. Expired time-lock: unopened message past expires_at returns 410 and notifies sender
      const expEnv = await buildEnvelope(alice, bob, chatId, 'Missed deadline');
      const expEvtP = new Promise<{ messageId: string; event: string }>((resolve) => {
        aliceSocket.on('timelock:update', (evt) => {
          if (evt.messageId === expEnv.messageId && evt.event === 'expired') resolve(evt);
        });
      });
      const createdExp = await api(`/api/chats/${chatId}/timelock`, {
        cookie: alice.cookie,
        body: {
          envelope: expEnv,
          unlockAt: new Date(Date.now() - 10_000).toISOString(),
          expiresAt: new Date(Date.now() - 2_000).toISOString(),
        },
      });
      expect(createdExp.status).toBe(201);

      const lateOpen = await api(`/api/timelocks/${expEnv.messageId}/open`, {
        method: 'POST',
        cookie: bob.cookie,
        body: {},
      });
      expect(lateOpen.status).toBe(410);
      const expEvt = await expEvtP;
      expect(expEvt.event).toBe('expired');
    } finally {
      aliceSocket.close();
    }
  });

  it('supports privacy settings, blocked contacts enforcement, and device session management', async () => {
    const alice = await signup();
    const bob = await signup();
    const chatId = await befriend(alice, bob);

    // Privacy settings update
    const priv = await api('/api/me/privacy', {
      method: 'PATCH',
      cookie: alice.cookie,
      body: { readReceiptsEnabled: false, autoBlurImages: false },
    });
    expect(priv.status).toBe(200);
    const me = await api('/api/me', { cookie: alice.cookie });
    const meUser = me.json?.['user'] as Record<string, unknown>;
    expect(meUser?.['readReceiptsEnabled']).toBe(false);
    expect(meUser?.['autoBlurImages']).toBe(false);

    // Block bob -> bob cannot send messages to alice
    const blk = await api('/api/me/blocked', {
      cookie: alice.cookie,
      body: { userId: bob.userId },
    });
    expect(blk.status).toBe(201);

    const envWhileBlocked = await buildEnvelope(bob, alice, chatId, 'blocked msg');
    const sendBlocked = await api(`/api/chats/${chatId}/messages`, {
      cookie: bob.cookie,
      body: { envelope: envWhileBlocked },
    });
    expect(sendBlocked.status).toBe(403);
    expect(sendBlocked.json?.['error']).toBe('user_blocked');

    // Unblock bob -> messaging works again
    const unblk = await api(`/api/me/blocked/${bob.userId}`, {
      method: 'DELETE',
      cookie: alice.cookie,
    });
    expect(unblk.status).toBe(200);

    const sendOk = await api(`/api/chats/${chatId}/messages`, {
      cookie: bob.cookie,
      body: { envelope: envWhileBlocked },
    });
    expect(sendOk.status).toBe(200);

    // Device / Session management: create a second login session, list both, revoke others
    const secondLogin = await api('/api/login', {
      body: { username: alice.username, password: 'password-123' },
    });
    expect(secondLogin.status).toBe(200);
    const secondCookie = (secondLogin.setCookie ?? '').split(';')[0]!;

    const sessionsRes = await api('/api/me/sessions', { cookie: secondCookie });
    expect(sessionsRes.status).toBe(200);
    const sessions = sessionsRes.json?.['sessions'] as Array<{ id: string; current: boolean }>;
    expect(sessions.length).toBe(2);
    expect(sessions.filter((s) => s.current).length).toBe(1);

    const revOthers = await api('/api/me/sessions/revoke-others', {
      method: 'POST',
      cookie: secondCookie,
      body: {},
    });
    expect(revOthers.status).toBe(200);
    expect(revOthers.json?.['revoked']).toBe(1);

    const oldMe = await api('/api/me', { cookie: alice.cookie });
    expect(oldMe.status).toBe(401);
  });

  it('registers and verifies a WebAuthn biometric credential end-to-end', async () => {
    const alice = await signup();
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const spkiB64Url = (publicKey.export({ type: 'spki', format: 'der' }) as Buffer).toString('base64url');
    const credentialId = `cred-${newUuid()}`;

    const regOpts = await api('/api/webauthn/register/options', {
      method: 'POST',
      cookie: alice.cookie,
      body: {},
    });
    expect(regOpts.status).toBe(200);
    const regChallenge = regOpts.json?.['challenge'] as string;
    const rpId = (regOpts.json?.['rp'] as { id: string }).id;

    const clientDataReg = Buffer.from(
      JSON.stringify({ type: 'webauthn.create', challenge: regChallenge, origin: base }),
      'utf8',
    ).toString('base64url');
    const rpHash = createHash('sha256').update(rpId).digest();
    const authDataReg = Buffer.concat([rpHash, Buffer.from([0x05]), Buffer.alloc(4)]).toString('base64url');

    const regVerify = await api('/api/webauthn/register/verify', {
      method: 'POST',
      cookie: alice.cookie,
      body: {
        credentialId,
        clientDataJSON: clientDataReg,
        authenticatorData: authDataReg,
        publicKeySpki: spkiB64Url,
        transports: ['internal'],
        label: 'Test Laptop',
      },
    });
    expect(regVerify.status).toBe(201);

    // Now login with WebAuthn assertion
    const loginOpts = await api('/api/webauthn/login/options', {
      method: 'POST',
      body: { username: alice.username },
    });
    expect(loginOpts.status).toBe(200);
    const loginChallenge = loginOpts.json?.['challenge'] as string;

    const clientDataBuf = Buffer.from(
      JSON.stringify({ type: 'webauthn.get', challenge: loginChallenge, origin: base }),
      'utf8',
    );
    const authDataBuf = Buffer.concat([rpHash, Buffer.from([0x05]), Buffer.from([0, 0, 0, 1])]);
    const signedData = Buffer.concat([authDataBuf, createHash('sha256').update(clientDataBuf).digest()]);
    const sigBuf = cryptoSign('sha256', signedData, privateKey);

    const loginVerify = await api('/api/webauthn/login/verify', {
      method: 'POST',
      body: {
        credentialId,
        clientDataJSON: clientDataBuf.toString('base64url'),
        authenticatorData: authDataBuf.toString('base64url'),
        signature: sigBuf.toString('base64url'),
      },
    });
    expect(loginVerify.status).toBe(200);
    expect((loginVerify.json?.['user'] as { username: string }).username).toBe(alice.username);
  });
});
