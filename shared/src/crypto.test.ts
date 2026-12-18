import { describe, it, expect } from 'vitest';
import {
  encryptContextLockedPayload,
  decryptContextLockedPayload,
  normalizeContextAnswer,
  generateAccountKeys,
  buildKeyBundle,
  verifyKeyBundle,
  deriveDirectionKey,
  encryptMessage,
  decryptMessage,
  accountFingerprint,
  safetyCode,
  importEcdhPublicKey,
  encryptMediaBytes,
  decryptMediaBytes,
  generateSenderKey,
  wrapSenderKeyForMember,
  unwrapSenderKeyFromMember,
  encryptGroupMessage,
  decryptGroupMessage,
  generateRecoveryKey,
  encryptBackup,
  decryptBackup,
} from './crypto.ts';
import { encodeAad, makeEnvelope, validateEnvelope, aadForEnvelope } from './envelope.ts';
import { decodeMessagePayload, encodeMediaPayload, encodeTextPayload, mediaCategory } from './payload.ts';
import { encodeContextLockedPayload, encodeEditPayload, encodeDeletePayload, encodeReactionPayload, isControlPayload } from './payload.ts';
import { newUuid, base64ToBytes, uuidToBytes, constantTimeEqual, utf8Encode } from './util.ts';

async function makeAccount() {
  const id = newUuid();
  const keys = await generateAccountKeys();
  const bundle = await buildKeyBundle(id, keys);
  return { id, keys, bundle };
}

/** Set up two accounts and both direction keys as each side would compute them. */
async function makePair() {
  const alice = await makeAccount();
  const bob = await makeAccount();
  const chatId = newUuid();

  const aliceEcdhPub = await importEcdhPublicKey(bob.bundle.ecdhPub);
  const bobEcdhPub = await importEcdhPublicKey(alice.bundle.ecdhPub);

  // Key for alice -> bob as computed by alice (encrypting)
  const a2bByAlice = await deriveDirectionKey(
    alice.keys.ecdh.privateKey,
    aliceEcdhPub,
    chatId,
    alice.id,
    bob.id,
  );
  // Same direction as computed by bob (decrypting)
  const a2bByBob = await deriveDirectionKey(
    bob.keys.ecdh.privateKey,
    bobEcdhPub,
    chatId,
    alice.id,
    bob.id,
  );
  // Reverse direction keys
  const b2aByBob = await deriveDirectionKey(
    bob.keys.ecdh.privateKey,
    bobEcdhPub,
    chatId,
    bob.id,
    alice.id,
  );
  return { alice, bob, chatId, a2bByAlice, a2bByBob, b2aByBob };
}

describe('key bundles', () => {
  it('signs and verifies a valid bundle', async () => {
    const acc = await makeAccount();
    expect(await verifyKeyBundle(acc.bundle)).toBe(true);
  });

  it('rejects a bundle with a substituted ECDH key', async () => {
    const acc = await makeAccount();
    const other = await makeAccount();
    const tampered = { ...acc.bundle, ecdhPub: other.bundle.ecdhPub };
    expect(await verifyKeyBundle(tampered)).toBe(false);
  });

  it('rejects a bundle bound to a different account id', async () => {
    const acc = await makeAccount();
    const tampered = { ...acc.bundle, accountId: newUuid() };
    expect(await verifyKeyBundle(tampered)).toBe(false);
  });

  it('produces different fingerprints for different accounts', async () => {
    const a = await makeAccount();
    const b = await makeAccount();
    const fa = await accountFingerprint(a.bundle);
    const fb = await accountFingerprint(b.bundle);
    expect(constantTimeEqual(fa, fb)).toBe(false);
  });
});

describe('safety codes', () => {
  it('is identical regardless of who verifies whom', async () => {
    const a = await makeAccount();
    const b = await makeAccount();
    const fa = await accountFingerprint(a.bundle);
    const fb = await accountFingerprint(b.bundle);
    const codeAB = await safetyCode(fa, fb);
    const codeBA = await safetyCode(fb, fa);
    expect(codeAB).toBe(codeBA);
    expect(codeAB).toMatch(/^(\d{5} ){5}\d{5}$/);
  });

  it('changes if either key bundle changes', async () => {
    const a = await makeAccount();
    const b = await makeAccount();
    const b2 = await makeAccount();
    const fa = await accountFingerprint(a.bundle);
    const fb = await accountFingerprint(b.bundle);
    const fb2 = await accountFingerprint(b2.bundle);
    expect(await safetyCode(fa, fb)).not.toBe(await safetyCode(fa, fb2));
  });
});

describe('direction keys', () => {
  it('both endpoints derive the same key for a direction', async () => {
    const { alice, bob, chatId, a2bByAlice, a2bByBob } = await makePair();
    const parts = { chatId, senderId: alice.id, messageId: newUuid(), clientSentAt: Date.now() };
    const { iv, ciphertext } = await encryptMessage(a2bByAlice, parts, 'hello bob');
    const env = makeEnvelope({ ...parts, iv }, ciphertext);
    const plaintext = await decryptMessage(a2bByBob, env);
    expect(plaintext).toBe('hello bob');
    expect(bob.id).not.toBe(alice.id);
  });

  it('the reverse direction key cannot decrypt forward-direction messages', async () => {
    const { alice, chatId, a2bByAlice, b2aByBob } = await makePair();
    const parts = { chatId, senderId: alice.id, messageId: newUuid(), clientSentAt: Date.now() };
    const { iv, ciphertext } = await encryptMessage(a2bByAlice, parts, 'secret');
    const env = makeEnvelope({ ...parts, iv }, ciphertext);
    await expect(decryptMessage(b2aByBob, env)).rejects.toThrow();
  });
});

describe('message encryption', () => {
  it('roundtrips unicode text', async () => {
    const { alice, chatId, a2bByAlice, a2bByBob } = await makePair();
    const parts = { chatId, senderId: alice.id, messageId: newUuid(), clientSentAt: Date.now() };
    const text = 'Unicode test — éèê  🔐';
    const { iv, ciphertext } = await encryptMessage(a2bByAlice, parts, text);
    const env = makeEnvelope({ ...parts, iv }, ciphertext);
    expect(await decryptMessage(a2bByBob, env)).toBe(text);
  });

  it('uses a unique IV per message', async () => {
    const { alice, chatId, a2bByAlice } = await makePair();
    const p1 = { chatId, senderId: alice.id, messageId: newUuid(), clientSentAt: Date.now() };
    const p2 = { chatId, senderId: alice.id, messageId: newUuid(), clientSentAt: Date.now() };
    const r1 = await encryptMessage(a2bByAlice, p1, 'same text');
    const r2 = await encryptMessage(a2bByAlice, p2, 'same text');
    expect(constantTimeEqual(r1.iv, r2.iv)).toBe(false);
  });

  it('rejects a ciphertext with a single flipped bit (tampered tag/ct fixture)', async () => {
    const { alice, chatId, a2bByAlice, a2bByBob } = await makePair();
    const parts = { chatId, senderId: alice.id, messageId: newUuid(), clientSentAt: Date.now() };
    const { iv, ciphertext } = await encryptMessage(a2bByAlice, parts, 'integrity check');
    const tampered = new Uint8Array(ciphertext);
    tampered[0] = (tampered[0] ?? 0) ^ 0x01;
    const env = makeEnvelope({ ...parts, iv }, tampered);
    await expect(decryptMessage(a2bByBob, env)).rejects.toThrow();
  });

  it('rejects when an authenticated header field is altered after encryption', async () => {
    const { alice, chatId, a2bByAlice, a2bByBob } = await makePair();
    const parts = { chatId, senderId: alice.id, messageId: newUuid(), clientSentAt: Date.now() };
    const { iv, ciphertext } = await encryptMessage(a2bByAlice, parts, 'header binding');
    const env = makeEnvelope({ ...parts, iv }, ciphertext);
    // Alter authenticated metadata without re-encrypting — must fail tag verification
    const forged = { ...env, clientSentAt: env.clientSentAt + 1 };
    await expect(decryptMessage(a2bByBob, forged)).rejects.toThrow();
    const forgedId = { ...env, chatId: newUuid() };
    await expect(decryptMessage(a2bByBob, forgedId)).rejects.toThrow();
  });
});

describe('envelope format', () => {
  it('encodes the AAD as exactly 69 bytes in the documented layout', async () => {
    const chatId = newUuid();
    const senderId = newUuid();
    const messageId = newUuid();
    const iv = new Uint8Array(12).fill(7);
    const clientSentAt = 1732000000000;
    const aad = encodeAad({ chatId, senderId, messageId, iv, clientSentAt });
    expect(aad.length).toBe(69);
    expect(aad[0]).toBe(1); // version byte
    // layout: [0]=v [1..16]=chatId [17..32]=senderId [33..48]=messageId [49..60]=iv [61..68]=clientSentAt
    expect(constantTimeEqual(aad.subarray(1, 17), uuidToBytes(chatId))).toBe(true);
    expect(constantTimeEqual(aad.subarray(17, 33), uuidToBytes(senderId))).toBe(true);
    expect(constantTimeEqual(aad.subarray(33, 49), uuidToBytes(messageId))).toBe(true);
    expect(constantTimeEqual(aad.subarray(49, 61), iv)).toBe(true);
    const tsView = new DataView(aad.buffer, 61, 8);
    expect(tsView.getBigUint64(0, false)).toBe(BigInt(clientSentAt));
  });

  it('validates good envelopes and rejects malformed ones', async () => {
    const { alice, chatId, a2bByAlice } = await makePair();
    const parts = { chatId, senderId: alice.id, messageId: newUuid(), clientSentAt: Date.now() };
    const { iv, ciphertext } = await encryptMessage(a2bByAlice, parts, 'x');
    const env = makeEnvelope({ ...parts, iv }, ciphertext);
    const good = validateEnvelope(JSON.parse(JSON.stringify(env)));
    expect(good.ok).toBe(true);

    expect(validateEnvelope(null).ok).toBe(false);
    expect(validateEnvelope({ ...env, v: 2 }).ok).toBe(false);
    expect(validateEnvelope({ ...env, chatId: 'not-a-uuid' }).ok).toBe(false);
    expect(validateEnvelope({ ...env, iv: env.iv.slice(0, 4) }).ok).toBe(false);
    expect(validateEnvelope({ ...env, ct: '' }).ok).toBe(false);
    expect(validateEnvelope({ ...env, clientSentAt: -5 }).ok).toBe(false);
  });

  it('aadForEnvelope matches encodeAad for the same fields', async () => {
    const { alice, chatId, a2bByAlice } = await makePair();
    const parts = { chatId, senderId: alice.id, messageId: newUuid(), clientSentAt: Date.now() };
    const { iv, ciphertext } = await encryptMessage(a2bByAlice, parts, 'x');
    const env = makeEnvelope({ ...parts, iv }, ciphertext);
    const direct = encodeAad(parts instanceof Object ? { ...parts, iv } : parts);
    const viaEnv = aadForEnvelope(env);
    expect(constantTimeEqual(direct, viaEnv)).toBe(true);
    expect(base64ToBytes(env.iv).length).toBe(12);
  });
});

describe('encrypted media', () => {
  it('encrypts and decrypts arbitrary binary blobs with SHA-256 integrity', async () => {
    const original = utf8Encode('binary file content — PDF or JPEG bytes');
    const enc = await encryptMediaBytes(original);
    expect(constantTimeEqual(enc.ciphertext, original)).toBe(false);
    const decrypted = await decryptMediaBytes(enc.ciphertext, enc.keyB64, enc.ivB64, enc.sha256B64);
    expect(constantTimeEqual(decrypted, original)).toBe(true);
  });

  it('rejects tampered media blobs on SHA-256 check', async () => {
    const enc = await encryptMediaBytes(utf8Encode('authentic media'));
    const tampered = new Uint8Array(enc.ciphertext);
    tampered[0] = (tampered[0] ?? 0) ^ 0xff;
    await expect(decryptMediaBytes(tampered, enc.keyB64, enc.ivB64, enc.sha256B64)).rejects.toThrow();
  });
});

describe('group sender keys', () => {
  it('wraps sender key per member and encrypts once for all group members', async () => {
    const alice = await makeAccount();
    const bob = await makeAccount();
    const carol = await makeAccount();
    const groupId = newUuid();

    const aliceSenderKey = generateSenderKey();
    const bobPub = await importEcdhPublicKey(bob.bundle.ecdhPub);
    const carolPub = await importEcdhPublicKey(carol.bundle.ecdhPub);
    const alicePub = await importEcdhPublicKey(alice.bundle.ecdhPub);

    const wrappedForBob = await wrapSenderKeyForMember(
      alice.keys.ecdh.privateKey,
      bobPub,
      groupId,
      alice.id,
      bob.id,
      aliceSenderKey,
    );
    const wrappedForCarol = await wrapSenderKeyForMember(
      alice.keys.ecdh.privateKey,
      carolPub,
      groupId,
      alice.id,
      carol.id,
      aliceSenderKey,
    );

    const bobKey = await unwrapSenderKeyFromMember(
      bob.keys.ecdh.privateKey,
      alicePub,
      groupId,
      alice.id,
      bob.id,
      wrappedForBob,
    );
    const carolKey = await unwrapSenderKeyFromMember(
      carol.keys.ecdh.privateKey,
      alicePub,
      groupId,
      alice.id,
      carol.id,
      wrappedForCarol,
    );
    expect(constantTimeEqual(bobKey, aliceSenderKey)).toBe(true);
    expect(constantTimeEqual(carolKey, aliceSenderKey)).toBe(true);

    // Carol cannot unwrap the key wrapped for Bob
    await expect(
      unwrapSenderKeyFromMember(carol.keys.ecdh.privateKey, alicePub, groupId, alice.id, bob.id, wrappedForBob),
    ).rejects.toThrow();

    const parts = { chatId: groupId, senderId: alice.id, messageId: newUuid(), clientSentAt: Date.now() };
    const { iv, ciphertext } = await encryptGroupMessage(aliceSenderKey, parts, 'hello group!');
    const env = makeEnvelope({ ...parts, iv }, ciphertext);

    expect(await decryptGroupMessage(bobKey, env)).toBe('hello group!');
    expect(await decryptGroupMessage(carolKey, env)).toBe('hello group!');
  });
});

describe('payloads and encrypted backups', () => {
  it('encodes and decodes text, media, and legacy raw text payloads', () => {
    expect(decodeMessagePayload('legacy plain text')).toEqual({ __cc: 1, kind: 'text', text: 'legacy plain text' });
    const t = encodeTextPayload('hello');
    expect(decodeMessagePayload(t)).toEqual({ __cc: 1, kind: 'text', text: 'hello' });
    const m = encodeMediaPayload({
      mediaId: 'id-1',
      fileName: 'photo.jpg',
      mimeType: 'image/jpeg',
      size: 1234,
      keyB64: 'k',
      ivB64: 'i',
      sha256B64: 's',
      caption: 'sunset',
    });
    const decoded = decodeMessagePayload(m);
    expect(decoded.kind).toBe('media');
    if (decoded.kind === 'media') {
      expect(decoded.caption).toBe('sunset');
      expect(mediaCategory(decoded.mimeType)).toBe('image');
    }
  });

  it('encrypts and restores backups with recovery key and rejects wrong keys', async () => {
    const recoveryKey = generateRecoveryKey();
    expect(recoveryKey).toMatch(/^([A-Z2-9]{4}-){7}[A-Z2-9]{4}$/);
    const backup = await encryptBackup(JSON.stringify({ messages: [1, 2, 3] }), recoveryKey);
    expect(backup.ctB64).not.toContain('messages');
    const restored = await decryptBackup(backup, recoveryKey);
    expect(JSON.parse(restored)).toEqual({ messages: [1, 2, 3] });
    await expect(decryptBackup(backup, generateRecoveryKey())).rejects.toThrow();
  });
});

describe('Context-verified local unlocking & new payload types', () => {
  it('encrypts locally with normalized answer and rejects wrong answers', async () => {
    expect(normalizeContextAnswer('  Project   Alpha ')).toBe('project alpha');
    const locked = await encryptContextLockedPayload('Top Secret Doc Key', 'Project Alpha');
    expect(locked.ctB64).not.toContain('Top Secret');

    // Case- and whitespace-insensitive match unlocks locally
    const unlocked = await decryptContextLockedPayload(locked, '  project   alpha ');
    expect(unlocked).toBe('Top Secret Doc Key');

    // Wrong answer fails AES-GCM authentication and returns null
    const wrong = await decryptContextLockedPayload(locked, 'project beta');
    expect(wrong).toBeNull();
  });

  it('encodes and decodes context_locked, sensitive text, edit, delete, and reaction payloads', () => {
    const sensitiveText = decodeMessagePayload(encodeTextPayload('spoiler', undefined, true));
    expect(sensitiveText.kind).toBe('text');
    if (sensitiveText.kind === 'text') {
      expect(sensitiveText.sensitive).toBe(true);
    }

    const ctxRaw = encodeContextLockedPayload({
      question: 'What city?',
      saltB64: 'c2FsdA==',
      ivB64: 'aXY=',
      ctB64: 'Y3Q=',
      iterations: 100000,
      lockedKind: 'media',
      fileName: 'contract.pdf',
      mimeType: 'application/pdf',
      size: 4096,
    });
    const ctx = decodeMessagePayload(ctxRaw);
    expect(ctx.kind).toBe('context_locked');
    if (ctx.kind === 'context_locked') {
      expect(ctx.question).toBe('What city?');
      expect(ctx.fileName).toBe('contract.pdf');
    }

    const targetId = newUuid();
    const edit = decodeMessagePayload(encodeEditPayload(targetId, 'updated text', 12345));
    expect(isControlPayload(edit)).toBe(true);
    expect(edit.kind).toBe('edit');

    const del = decodeMessagePayload(encodeDeletePayload(targetId));
    expect(isControlPayload(del)).toBe(true);
    expect(del.kind).toBe('delete');

    const react = decodeMessagePayload(encodeReactionPayload(targetId, '👍', 'add'));
    expect(isControlPayload(react)).toBe(true);
    expect(react.kind).toBe('reaction');
  });
});
