/**
 * Browser persistence (IndexedDB). Stores:
 *  - keys:            non-extractable CryptoKey pairs per account
 *  - messages:        1:1 ciphertext envelopes (plaintext never written to disk)
 *  - contacts:        pinned key fingerprints and verification state per chat
 *  - groupMessages:   group ciphertext envelopes
 *  - groupSenderKeys: sender keys per (groupId, senderId, keyVersion)
 */

import { openDB, type IDBPDatabase } from 'idb';
import type { Envelope } from '@relayview/shared/envelope';
import type { GroupEnvelope } from '@relayview/shared/types';

export type SendState = 'sending' | 'queued' | 'delivered' | 'read' | 'expired' | 'failed';

export interface LocalMessage {
  chatId: string;
  messageId: string;
  direction: 'in' | 'out';
  senderId: string;
  envelope: Envelope;
  /** ms timestamp — when this browser persisted its copy */
  localSavedAt: number;
  /** outgoing only: last known delivery state */
  sendState: SendState | null;
  /** relay-reported acceptance time, when known */
  acceptedAt: string | null;
  readAt?: string;
}

export interface LocalGroupMessage {
  groupId: string;
  messageId: string;
  direction: 'in' | 'out';
  senderId: string;
  senderUsername: string;
  keyVersion: number;
  envelope: GroupEnvelope;
  localSavedAt: number;
  sendState: SendState | null;
  acceptedAt: string | null;
}

export interface StoredSenderKey {
  groupId: string;
  senderId: string;
  keyVersion: number;
  keyB64: string;
  createdAt: number;
}

export type VerificationState = 'unverified' | 'verified' | 'key_changed';

export interface ContactRecord {
  chatId: string;
  peerId: string;
  peerUsername: string;
  /** hex fingerprint pinned at verification time; null before first verification */
  pinnedFingerprint: string | null;
  verifiedAt: number | null;
}

interface KeyRecord {
  accountId: string;
  ecdh: CryptoKeyPair;
  ecdsa: CryptoKeyPair;
}

const DB_NAME = 'relayview';
const DB_VERSION = 2;

let dbPromise: Promise<IDBPDatabase> | null = null;

function db(): Promise<IDBPDatabase> {
  dbPromise ??= openDB(DB_NAME, DB_VERSION, {
    upgrade(d, oldVersion) {
      if (oldVersion < 1) {
        d.createObjectStore('keys', { keyPath: 'accountId' });
        const messages = d.createObjectStore('messages', { keyPath: ['chatId', 'messageId'] });
        messages.createIndex('byChat', 'chatId');
        d.createObjectStore('contacts', { keyPath: 'chatId' });
      }
      if (oldVersion < 2) {
        if (!d.objectStoreNames.contains('groupMessages')) {
          const gm = d.createObjectStore('groupMessages', { keyPath: ['groupId', 'messageId'] });
          gm.createIndex('byGroup', 'groupId');
        }
        if (!d.objectStoreNames.contains('groupSenderKeys')) {
          const gsk = d.createObjectStore('groupSenderKeys', {
            keyPath: ['groupId', 'senderId', 'keyVersion'],
          });
          gsk.createIndex('byGroup', 'groupId');
        }
      }
    },
  });
  return dbPromise;
}

/* ---------------- keys ---------------- */

export async function saveKeys(accountId: string, ecdh: CryptoKeyPair, ecdsa: CryptoKeyPair): Promise<void> {
  await (await db()).put('keys', { accountId, ecdh, ecdsa } satisfies KeyRecord);
}

export async function loadKeys(accountId: string): Promise<KeyRecord | null> {
  const rec = await (await db()).get('keys', accountId);
  return rec ?? null;
}

export async function hasKeys(accountId: string): Promise<boolean> {
  return !!(await (await db()).getKey('keys', accountId));
}

/* ---------------- 1:1 messages ---------------- */

export async function saveMessage(msg: LocalMessage): Promise<void> {
  await (await db()).put('messages', msg);
}

export async function getMessage(chatId: string, messageId: string): Promise<LocalMessage | null> {
  return (await (await db()).get('messages', [chatId, messageId])) ?? null;
}

export async function getChatMessages(chatId: string): Promise<LocalMessage[]> {
  const rows = (await (await db()).getAllFromIndex('messages', 'byChat', chatId)) as LocalMessage[];
  return rows.sort((a, b) => a.envelope.clientSentAt - b.envelope.clientSentAt);
}

export async function updateSendState(
  chatId: string,
  messageId: string,
  sendState: SendState,
  acceptedAt?: string | null,
): Promise<void> {
  const store = (await db()).transaction('messages', 'readwrite').objectStore('messages');
  const existing: LocalMessage | undefined = await store.get([chatId, messageId]);
  if (!existing) return;
  if (existing.sendState !== 'read') existing.sendState = sendState;
  if (acceptedAt !== undefined) existing.acceptedAt = acceptedAt;
  await store.put(existing);
}

export async function saveReadReceipts(chatId: string, receipts: { messageId: string; readAt: string }[]): Promise<void> {
  const transaction = (await db()).transaction('messages', 'readwrite');
  const store = transaction.objectStore('messages');
  for (const receipt of receipts) {
    const message: LocalMessage | undefined = await store.get([chatId, receipt.messageId]);
    if (message?.direction !== 'out' || message.readAt) continue;
    await store.put({ ...message, sendState: 'read', readAt: receipt.readAt });
  }
  await transaction.done;
}

/* ---------------- group messages & sender keys ---------------- */

export async function saveGroupMessage(msg: LocalGroupMessage): Promise<void> {
  await (await db()).put('groupMessages', msg);
}

export async function getGroupMessage(groupId: string, messageId: string): Promise<LocalGroupMessage | null> {
  return (await (await db()).get('groupMessages', [groupId, messageId])) ?? null;
}

export async function getGroupMessages(groupId: string): Promise<LocalGroupMessage[]> {
  const rows = (await (await db()).getAllFromIndex('groupMessages', 'byGroup', groupId)) as LocalGroupMessage[];
  return rows.sort((a, b) => a.envelope.clientSentAt - b.envelope.clientSentAt);
}

export async function updateGroupMessageState(
  groupId: string,
  messageId: string,
  sendState: SendState,
  acceptedAt?: string | null,
): Promise<void> {
  const store = (await db()).transaction('groupMessages', 'readwrite').objectStore('groupMessages');
  const existing: LocalGroupMessage | undefined = await store.get([groupId, messageId]);
  if (!existing) return;
  existing.sendState = sendState;
  if (acceptedAt !== undefined) existing.acceptedAt = acceptedAt;
  await store.put(existing);
}

export async function saveGroupSenderKey(rec: StoredSenderKey): Promise<void> {
  await (await db()).put('groupSenderKeys', rec);
}

export async function getGroupSenderKey(
  groupId: string,
  senderId: string,
  keyVersion: number,
): Promise<StoredSenderKey | null> {
  return (await (await db()).get('groupSenderKeys', [groupId, senderId, keyVersion])) ?? null;
}

export async function getLatestSenderKeyFor(groupId: string, senderId: string): Promise<StoredSenderKey | null> {
  const all = (await (await db()).getAllFromIndex('groupSenderKeys', 'byGroup', groupId)) as StoredSenderKey[];
  const matching = all.filter((k) => k.senderId === senderId);
  if (matching.length === 0) return null;
  return matching.reduce((a, b) => (a.keyVersion >= b.keyVersion ? a : b));
}

/* ---------------- contacts / verification pins ---------------- */

export async function saveContact(rec: ContactRecord): Promise<void> {
  await (await db()).put('contacts', rec);
}

export async function getContact(chatId: string): Promise<ContactRecord | null> {
  return (await (await db()).get('contacts', chatId)) ?? null;
}

export async function getAllContacts(): Promise<ContactRecord[]> {
  return (await db()).getAll('contacts');
}

/* ---------------- backup export / restore ---------------- */

export interface BackupSnapshot {
  accountId: string;
  exportedAt: string;
  contacts: ContactRecord[];
  messages: LocalMessage[];
  groupMessages: LocalGroupMessage[];
  groupSenderKeys: StoredSenderKey[];
}

export async function exportLocalBackupSnapshot(
  accountId: string,
  chatIds: string[],
  groupIds: string[],
): Promise<BackupSnapshot> {
  const d = await db();
  const contacts: ContactRecord[] = [];
  const messages: LocalMessage[] = [];
  for (const chatId of chatIds) {
    const c = await d.get('contacts', chatId);
    if (c) contacts.push(c as ContactRecord);
    const msgs = (await d.getAllFromIndex('messages', 'byChat', chatId)) as LocalMessage[];
    messages.push(...msgs);
  }
  const groupMessages: LocalGroupMessage[] = [];
  const groupSenderKeys: StoredSenderKey[] = [];
  for (const groupId of groupIds) {
    const gms = (await d.getAllFromIndex('groupMessages', 'byGroup', groupId)) as LocalGroupMessage[];
    groupMessages.push(...gms);
    const gks = (await d.getAllFromIndex('groupSenderKeys', 'byGroup', groupId)) as StoredSenderKey[];
    groupSenderKeys.push(...gks);
  }
  return {
    accountId,
    exportedAt: new Date().toISOString(),
    contacts,
    messages,
    groupMessages,
    groupSenderKeys,
  };
}

export async function importLocalBackupSnapshot(snapshot: BackupSnapshot): Promise<{ messagesRestored: number }> {
  const d = await db();
  const tx = d.transaction(['contacts', 'messages', 'groupMessages', 'groupSenderKeys'], 'readwrite');
  for (const c of snapshot.contacts ?? []) {
    await tx.objectStore('contacts').put(c);
  }
  let messagesRestored = 0;
  for (const m of snapshot.messages ?? []) {
    await tx.objectStore('messages').put(m);
    messagesRestored++;
  }
  for (const gm of snapshot.groupMessages ?? []) {
    await tx.objectStore('groupMessages').put(gm);
    messagesRestored++;
  }
  for (const gk of snapshot.groupSenderKeys ?? []) {
    await tx.objectStore('groupSenderKeys').put(gk);
  }
  await tx.done;
  return { messagesRestored };
}

/**
 * Remove everything one account ever wrote to this browser profile: its
 * keys plus the messages, group records and contact pins.
 */
export async function deleteAccountData(
  accountId: string,
  chatIds: string[],
  groupIds: string[] = [],
): Promise<void> {
  const d = await db();
  const tx = d.transaction(['keys', 'messages', 'contacts', 'groupMessages', 'groupSenderKeys'], 'readwrite');
  await tx.objectStore('keys').delete(accountId);
  for (const chatId of chatIds) {
    await tx.objectStore('contacts').delete(chatId);
    const keys = (await tx.objectStore('messages').index('byChat').getAllKeys(chatId)) as [string, string][];
    for (const key of keys) {
      await tx.objectStore('messages').delete(key);
    }
  }
  for (const groupId of groupIds) {
    const gmKeys = (await tx.objectStore('groupMessages').index('byGroup').getAllKeys(groupId)) as [string, string][];
    for (const key of gmKeys) await tx.objectStore('groupMessages').delete(key);
    const skKeys = (await tx.objectStore('groupSenderKeys').index('byGroup').getAllKeys(groupId)) as [
      string,
      string,
      number,
    ][];
    for (const key of skKeys) await tx.objectStore('groupSenderKeys').delete(key);
  }
  await tx.done;
}

export async function deleteMessage(chatId: string, messageId: string): Promise<void> {
  const d = await db();
  await d.delete('messages', [chatId, messageId]);
}

export async function deleteGroupMessage(groupId: string, messageId: string): Promise<void> {
  const d = await db();
  await d.delete('groupMessages', [groupId, messageId]);
}
