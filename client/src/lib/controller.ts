/**
 * Application controller: owns all client state and pipelines.
 * React subscribes through useSyncExternalStore; every mutation bumps the
 * snapshot version so views re-render.
 *
 * Pipelines:
 *  - 1:1 messaging: ECDH+HKDF direction keys, AES-GCM-256 envelopes, retry/dedupe
 *  - Encrypted media & files: random per-file AES-GCM-256 key + SHA-256, opaque blob upload
 *  - Group messaging: Sender Keys wrapped pairwise via ECDH+HKDF, encrypted once per message
 *  - Realtime: Socket.IO presence, typing indicators, read receipts, WebRTC call signaling
 *  - Encrypted backups: PBKDF2-SHA256 + AES-GCM-256 export/restore with recovery key
 */

import { io, type Socket } from 'socket.io-client';
import type {
  BlockedUser,
  CallAnswerPayload,
  CallHistoryRecord,
  ChatThemeId,
  NotificationSettings,
  TimeLockEvent,
  TimeLockRecord,
  CallControlPayload,
  CallIcePayload,
  CallOfferPayload,
  ChatSummary,
  GroupEnvelope,
  GroupSummary,
  NetworkInfo,
  PublicKeyBundle,
  RelayStatus,
  ServerToClientEvents,
  SessionUser,
  WrappedSenderKey,
} from '@relayview/shared/types';
import { MAX_MEDIA_BYTES } from '@relayview/shared/types';
import { makeEnvelope, validateEnvelope, type Envelope } from '@relayview/shared/envelope';
import {
  decodeMessagePayload,
  encodeContextLockedPayload,
  encodeDeletePayload,
  encodeEditPayload,
  encodeMediaPayload,
  encodeReactionPayload,
  encodeTextPayload,
  isControlPayload,
  previewTextForPayload,
  type DisplayPayload,
  type MessagePayload,
  type ViewOnce,
} from '@relayview/shared/payload';
import {
  decryptBackup,
  encryptContextLockedPayload,
  decryptGroupMessage,
  encryptBackup,
  encryptGroupMessage,
  encryptMediaBytes,
  generateRecoveryKey,
  generateSenderKey,
  importEcdhPublicKey,
  unwrapSenderKeyFromMember,
  verifyKeyBundle,
  wrapSenderKeyForMember,
  type AccountKeyPair,
  type EncryptedBackupFile,
} from '@relayview/shared/crypto';
import { base64ToBytes, bytesToBase64, newUuid } from '@relayview/shared/util';
import { api } from './api.ts';
import {
  loadChatThemes,
  loadNotificationSettings,
  loadPinnedChats,
  loadHiddenChats,
  loadUnreadCounts,
  playNotificationTone,
  saveChatThemes,
  saveHiddenChats,
  saveNotificationSettings,
  savePinnedChats,
  saveUnreadCounts,
  showDesktopNotification,
} from './preferences.ts';
import { loginWithBiometrics as webauthnLogin } from './webauthn.ts';
import * as db from './db.ts';
import { clearMediaCache } from './media-cache.ts';
import { idleCallState, WebRtcCallManager, type CallState } from './webrtc.ts';
import {
  buildKeyBundle,
  computeSafetyCode,
  decryptFromPeer,
  encryptForPeer,
  fingerprintHexOf,
  generateAndBundle,
  resolveVerification,
  clearDirectionKeyCache,
} from './crypto-engine.ts';
import type { ContactRecord, LocalGroupMessage, LocalMessage, SendState, VerificationState } from './db.ts';

export interface DisplayMessage {
  messageId: string;
  direction: 'in' | 'out';
  senderId: string;
  senderUsername?: string;
  plaintext: string | null;
  payload: DisplayPayload | null;
  clientSentAt: number;
  sendState: SendState | null;
  acceptedAt: string | null;
  readAt?: string;
  editedAt?: number;
  reactions?: Record<string, string[]>;
  timeLock?: TimeLockRecord;
}

export interface TimeLockAlert {
  id: string;
  chatId: string;
  messageId: string;
  text: string;
  at: number;
}

/**
 * Fold encrypted control payloads (edit, delete, reaction) onto their target
 * display messages in chronological order, and hide control payloads from view.
 */
type RawDisplayMessage = Omit<DisplayMessage, 'payload'> & { payload: MessagePayload | null };

function foldDisplayMessages(raw: RawDisplayMessage[]): DisplayMessage[] {
  const byId = new Map<string, DisplayMessage>();
  const order: string[] = [];

  for (const m of raw) {
    const p = m.payload;
    if (p && isControlPayload(p)) {
      const target = byId.get(p.targetMessageId);
      if (!target) continue;
      if (p.kind === 'edit') {
        if (target.senderId === m.senderId && target.payload?.kind === 'text') {
          byId.set(target.messageId, {
            ...target,
            plaintext: p.newText,
            payload: { ...target.payload, text: p.newText },
            editedAt: p.editedAt,
          });
        }
      } else if (p.kind === 'delete') {
        if (target.senderId === m.senderId || m.direction === 'out') {
          byId.delete(target.messageId);
        }
      } else if (p.kind === 'reaction') {
        const nextReactions: Record<string, string[]> = { ...(target.reactions ?? {}) };
        const users = new Set(nextReactions[p.emoji] ?? []);
        if (p.action === 'add') users.add(m.senderId);
        else users.delete(m.senderId);
        if (users.size === 0) delete nextReactions[p.emoji];
        else nextReactions[p.emoji] = [...users];
        byId.set(target.messageId, { ...target, reactions: nextReactions });
      }
      continue;
    }

    const displayMsg: DisplayMessage = { ...m, payload: p };
    if (!byId.has(m.messageId)) {
      order.push(m.messageId);
    }
    byId.set(m.messageId, displayMsg);
  }

  const result: DisplayMessage[] = [];
  for (const id of order) {
    const msg = byId.get(id);
    if (msg) result.push(msg);
  }
  return result;
}

export interface ChatState {
  summary: ChatSummary;
  verification: VerificationState;
  peerFingerprint: string;
  peerBundle: PublicKeyBundle;
  contact: ContactRecord | null;
  messages: DisplayMessage[];
  messagesLoaded: boolean;
  /** sidebar preview of the most recent local message */
  preview?: { text: string | null; at: number; direction: 'in' | 'out' };
}

export interface GroupState {
  summary: GroupSummary;
  messages: DisplayMessage[];
  messagesLoaded: boolean;
  preview?: { text: string | null; at: number; senderUsername: string; direction: 'in' | 'out' };
}

export interface PresenceInfo {
  online: boolean;
  lastSeenAt: string | null;
}

export interface TypingEntry {
  userId: string;
  username: string;
}

export interface AppState {
  phase: 'booting' | 'unauthenticated' | 'ready';
  user: SessionUser | null;
  keysPresent: boolean;
  missingKeys: boolean;
  chats: ChatState[];
  groups: GroupState[];
  chatsLoaded: boolean;
  socketConnected: boolean;
  inviteToken: string | null;
  inviteExpiresAt: string | null;
  presence: Record<string, PresenceInfo>;
  typingByChat: Record<string, TypingEntry[]>;
  call: CallState;
  callHistoryByChat: Record<string, CallHistoryRecord[]>;
  networkInfo: NetworkInfo | null;
  pendingRecoveryKeys: string[] | null;
  ownFingerprint: string | null;
  chatThemes: Record<string, ChatThemeId>;
  pinnedChats: string[];
  /** Chat/group ids hidden from the main inbox (stored locally, same as pins). */
  hiddenChats: string[];
  unreadCounts: Record<string, number>;
  notifications: NotificationSettings;
  blockedUsers: BlockedUser[];
  timeLocksByChat: Record<string, TimeLockRecord[]>;
  timeLockAlerts: TimeLockAlert[];
}

const initialState: AppState = {
  phase: 'booting',
  user: null,
  keysPresent: false,
  missingKeys: false,
  chats: [],
  groups: [],
  chatsLoaded: false,
  socketConnected: false,
  inviteToken: null,
  inviteExpiresAt: null,
  presence: {},
  typingByChat: {},
  call: idleCallState,
  callHistoryByChat: {},
  networkInfo: null,
  pendingRecoveryKeys: null,
  ownFingerprint: null,
  chatThemes: loadChatThemes(),
  pinnedChats: loadPinnedChats(),
  hiddenChats: loadHiddenChats(),
  unreadCounts: loadUnreadCounts(),
  notifications: loadNotificationSettings(),
  blockedUsers: [],
  timeLocksByChat: {},
  timeLockAlerts: [],
};

type Listener = () => void;

class Controller {
  state: AppState = initialState;
  private version = 0;
  private listeners = new Set<Listener>();
  private socket: Socket | null = null;
  private keys: AccountKeyPair | null = null;
  private ownBundle: PublicKeyBundle | null = null;
  /** decryption plaintext cache: messageId -> raw plaintext (memory only) */
  private plaintextCache = new Map<string, string>();
  /** track which chat is currently open in UI for read receipts */
  private activeChatId: string | null = null;
  /** typing debounce timers */
  private typingTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private remoteTypingTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private pendingMediaListens = new Set<string>();
  private callManager: WebRtcCallManager;
  private rtcConfigLoaded = false;

  constructor() {
    this.callManager = new WebRtcCallManager(
      {
        emitOffer: (p) => this.socket?.emit('call:offer', p),
        emitRinging: (p) => this.socket?.emit('call:ringing', p),
        emitAnswer: (p) => this.socket?.emit('call:answer', p),
        emitIce: (p) => this.socket?.emit('call:ice', p),
        emitReject: (p) => this.socket?.emit('call:reject', p),
        emitHangup: (p) => this.socket?.emit('call:hangup', p),
      },
      (call) => this.patch({ call }),
    );
  }

  subscribe = (l: Listener): (() => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };

  getVersion = (): number => this.version;

  private notify(): void {
    this.version++;
    for (const l of this.listeners) l();
  }

  private patch(partial: Partial<AppState>): void {
    this.state = { ...this.state, ...partial };
    this.notify();
  }

  /* -------------------------------------------------------------- */
  /* bootstrap / auth                                                */
  /* -------------------------------------------------------------- */

  async bootstrap(): Promise<void> {
    const me = await api.me();
    if (!me.ok) {
      this.patch({ phase: 'unauthenticated', user: null });
      return;
    }
    await this.finishLogin(me.data.user);
  }

  private async finishLogin(user: SessionUser): Promise<void> {
    const keyRec = await db.loadKeys(user.id);
    let ownFingerprint: string | null = null;
    if (keyRec) {
      this.keys = { ecdh: keyRec.ecdh, ecdsa: keyRec.ecdsa };
      this.ownBundle = await buildKeyBundle(user.id, this.keys);
      ownFingerprint = await fingerprintHexOf(this.ownBundle);
    }
    this.patch({
      phase: 'ready',
      user,
      keysPresent: !!keyRec,
      missingKeys: !keyRec,
      ownFingerprint,
    });
    if (keyRec) {
      await this.afterKeysReady();
    }
  }

  private async afterKeysReady(): Promise<void> {
    await Promise.all([this.refreshChats(), this.refreshGroups(), this.refreshBlocked()]);
    this.connectSocket();
    await Promise.all([
      this.catchUpPending(),
      this.catchUpPendingGroupMessages(),
      this.refreshTimeLocks(),
      this.refreshCallHistory(),
      this.refreshRtcConfig(),
    ]);
    void this.fetchNetworkInfo();
  }

  async signup(username: string, password: string): Promise<{ ok: boolean; recoveryKeys?: string[]; error?: string }> {
    const userId = crypto.randomUUID();
    const { keys, bundle } = await generateAndBundle(userId);
    const res = await api.signup(userId, username, password, bundle);
    if (!res.ok) return { ok: false, error: res.error };
    await db.saveKeys(userId, keys.ecdh, keys.ecdsa);
    this.patch({ pendingRecoveryKeys: res.data.recoveryKeys });
    await this.finishLogin(res.data.user);
    return { ok: true, recoveryKeys: res.data.recoveryKeys };
  }

  dismissRecoveryKeys(): void {
    this.patch({ pendingRecoveryKeys: null });
  }

  async recoverAccount(
    username: string,
    recoveryKey: string,
    newPassword: string,
  ): Promise<{ ok: boolean; remainingKeys?: number; error?: string }> {
    const res = await api.recoverAccount(username, recoveryKey, newPassword);
    if (!res.ok) return { ok: false, error: res.error };
    await this.finishLogin(res.data.user);
    return { ok: true, remainingKeys: res.data.remainingKeys };
  }

  async loginWithBiometrics(username: string): Promise<{ ok: boolean; error?: string }> {
    const res = await webauthnLogin(username);
    if (!res.ok) return { ok: false, error: res.error };
    await this.finishLogin(res.user);
    return { ok: true };
  }

  async regenerateRecoveryKeys(password: string): Promise<{ ok: boolean; recoveryKeys?: string[]; error?: string }> {
    const res = await api.regenerateRecoveryKeys(password);
    if (!res.ok) return { ok: false, error: res.error };
    if (this.state.user) {
      this.patch({
        user: { ...this.state.user, recoveryKeysRemaining: res.data.remainingKeys },
      });
    }
    return { ok: true, recoveryKeys: res.data.recoveryKeys };
  }

  async updatePrivacy(patch: {
    stealthMode?: boolean;
    readReceiptsEnabled?: boolean;
    autoBlurImages?: boolean;
  }): Promise<{ ok: boolean; error?: string }> {
    const res = await api.updatePrivacy(patch);
    if (!res.ok) return { ok: false, error: res.error };
    this.patch({ user: res.data.user });
    return { ok: true };
  }

  async refreshBlocked(): Promise<void> {
    const res = await api.listBlocked();
    if (res.ok) this.patch({ blockedUsers: res.data.blocked });
  }

  async blockUser(target: { userId?: string; username?: string }): Promise<{ ok: boolean; error?: string }> {
    const res = await api.blockUser(target);
    if (!res.ok) return { ok: false, error: res.error };
    const existing = this.state.blockedUsers.filter((b) => b.userId !== res.data.blocked.userId);
    this.patch({ blockedUsers: [res.data.blocked, ...existing] });
    return { ok: true };
  }

  async unblockUser(userId: string): Promise<{ ok: boolean; error?: string }> {
    const res = await api.unblockUser(userId);
    if (!res.ok) return { ok: false, error: res.error };
    this.patch({ blockedUsers: this.state.blockedUsers.filter((b) => b.userId !== userId) });
    return { ok: true };
  }

  setChatTheme(id: string, themeId: ChatThemeId): void {
    const next = { ...this.state.chatThemes, [id]: themeId };
    saveChatThemes(next);
    this.patch({ chatThemes: next });
  }

  togglePinChat(id: string): void {
    const set = new Set(this.state.pinnedChats);
    if (set.has(id)) set.delete(id);
    else set.add(id);
    const next = [...set];
    savePinnedChats(next);
    this.patch({ pinnedChats: next });
  }

  setChatsHidden(ids: string[], hidden: boolean): void {
    const set = new Set(this.state.hiddenChats);
    for (const id of ids) {
      if (hidden) set.add(id);
      else set.delete(id);
    }
    const next = [...set];
    saveHiddenChats(next);
    this.patch({ hiddenChats: next });
  }

  toggleHideChat(id: string): void {
    this.setChatsHidden([id], !this.state.hiddenChats.includes(id));
  }

  clearUnread(id: string): void {
    if (!this.state.unreadCounts[id]) return;
    const next = { ...this.state.unreadCounts };
    delete next[id];
    saveUnreadCounts(next);
    this.patch({ unreadCounts: next });
  }

  private bumpUnread(id: string, title: string, body: string): void {
    if (this.activeChatId === id) return;
    const next = { ...this.state.unreadCounts, [id]: (this.state.unreadCounts[id] ?? 0) + 1 };
    saveUnreadCounts(next);
    this.patch({ unreadCounts: next });
    const n = this.state.notifications;
    if (n.soundEnabled) playNotificationTone();
    if (n.desktopEnabled) {
      showDesktopNotification(title, n.showPreview ? body : 'New encrypted message');
    }
  }

  updateNotifications(patch: Partial<NotificationSettings>): void {
    const next = { ...this.state.notifications, ...patch };
    saveNotificationSettings(next);
    this.patch({ notifications: next });
  }

  dismissTimeLockAlert(id: string): void {
    this.patch({ timeLockAlerts: this.state.timeLockAlerts.filter((a) => a.id !== id) });
  }

  async login(username: string, password: string): Promise<{ ok: boolean; error?: string }> {
    const res = await api.login(username, password);
    if (!res.ok) return { ok: false, error: res.error };
    await this.finishLogin(res.data.user);
    return { ok: true };
  }

  async regenerateKeys(): Promise<void> {
    if (!this.state.user) return;
    const { keys, bundle } = await generateAndBundle(this.state.user.id);
    const res = await api.replaceKeys(bundle);
    if (!res.ok) return;
    await db.saveKeys(this.state.user.id, keys.ecdh, keys.ecdsa);
    this.keys = keys;
    this.ownBundle = bundle;
    clearDirectionKeyCache();
    this.plaintextCache.clear();
    this.patch({ keysPresent: true, missingKeys: false });
    await this.afterKeysReady();
  }

  async logout(): Promise<void> {
    await api.logout();
    this.resetSessionState();
  }

  private resetSessionState(): void {
    this.callManager.cleanup();
    this.rtcConfigLoaded = false;
    this.socket?.close();
    this.socket = null;
    this.keys = null;
    this.ownBundle = null;
    this.activeChatId = null;
    this.plaintextCache.clear();
    clearDirectionKeyCache();
    clearMediaCache();
    this.pendingMediaListens = new Set();
    this.state = { ...initialState, phase: 'unauthenticated' };
    this.notify();
  }

  /* -------------------------------------------------------------- */
  /* account management                                              */
  /* -------------------------------------------------------------- */

  async changeUsername(username: string): Promise<{ ok: boolean; error?: string }> {
    const res = await api.changeUsername(username);
    if (!res.ok) return { ok: false, error: res.error };
    this.patch({ user: res.data.user });
    return { ok: true };
  }

  async setStealthMode(stealthMode: boolean): Promise<{ ok: boolean }> {
    const userId = this.state.user?.id;
    const result = await api.setStealthMode(stealthMode);
    const user = this.state.user;
    if (result.ok && user && user.id === userId) {
      this.patch({ user: { ...user, stealthMode: result.data.stealthMode } });
    }
    return { ok: result.ok };
  }

  async changePassword(currentPassword: string, newPassword: string): Promise<{ ok: boolean; error?: string }> {
    const res = await api.changePassword(currentPassword, newPassword);
    if (!res.ok) return { ok: false, error: res.error };
    return { ok: true };
  }

  async deleteAccount(password: string): Promise<{ ok: boolean; error?: string }> {
    const user = this.state.user;
    if (!user) return { ok: false, error: 'not_ready' };
    const res = await api.deleteAccount(password);
    if (!res.ok) return { ok: false, error: res.error };
    const chatIds = this.state.chats.map((c) => c.summary.chatId);
    const groupIds = this.state.groups.map((g) => g.summary.groupId);
    await db.deleteAccountData(user.id, chatIds, groupIds).catch(() => {});
    this.resetSessionState();
    return { ok: true };
  }

  /* -------------------------------------------------------------- */
  /* encrypted backups (recovery key)                                */
  /* -------------------------------------------------------------- */

  async exportEncryptedBackup(): Promise<{ backup: EncryptedBackupFile; recoveryKey: string } | null> {
    const user = this.state.user;
    if (!user) return null;
    const chatIds = this.state.chats.map((c) => c.summary.chatId);
    const groupIds = this.state.groups.map((g) => g.summary.groupId);
    const snapshot = await db.exportLocalBackupSnapshot(user.id, chatIds, groupIds);
    const recoveryKey = generateRecoveryKey();
    const backup = await encryptBackup(JSON.stringify(snapshot), recoveryKey);
    return { backup, recoveryKey };
  }

  async restoreEncryptedBackup(
    backupJson: string,
    recoveryKey: string,
  ): Promise<{ ok: boolean; messagesRestored?: number; error?: string }> {
    try {
      const parsed = JSON.parse(backupJson) as EncryptedBackupFile;
      const plain = await decryptBackup(parsed, recoveryKey);
      const snapshot = JSON.parse(plain) as db.BackupSnapshot;
      if (this.state.user && snapshot.accountId && snapshot.accountId !== this.state.user.id) {
        return { ok: false, error: 'different_account' };
      }
      const { messagesRestored } = await db.importLocalBackupSnapshot(snapshot);
      this.plaintextCache.clear();
      await Promise.all([this.refreshChats(), this.refreshGroups()]);
      return { ok: true, messagesRestored };
    } catch {
      return { ok: false, error: 'invalid_key_or_file' };
    }
  }

  /* -------------------------------------------------------------- */
  /* LAN network info                                                */
  /* -------------------------------------------------------------- */

  async fetchNetworkInfo(): Promise<NetworkInfo | null> {
    const res = await api.networkInfo();
    if (res.ok) {
      this.patch({ networkInfo: res.data });
      return res.data;
    }
    return null;
  }

  /* -------------------------------------------------------------- */
  /* 1:1 chats / contacts                                            */
  /* -------------------------------------------------------------- */

  async refreshChats(): Promise<void> {
    if (!this.keys) return;
    const res = await api.chats();
    if (!res.ok) return;
    const chats: ChatState[] = [];
    for (const summary of res.data.chats) {
      chats.push(await this.buildChatState(summary, true));
    }
    this.patch({ chats, chatsLoaded: true });
    for (const ch of chats) void this.refreshPreview(ch.summary.chatId);
  }

  private async buildChatState(summary: ChatSummary, preserveMessages: boolean): Promise<ChatState> {
    const contact = await db.getContact(summary.chatId);
    if (!contact) {
      const fresh: ContactRecord = {
        chatId: summary.chatId,
        peerId: summary.peer.id,
        peerUsername: summary.peer.username,
        pinnedFingerprint: null,
        verifiedAt: null,
      };
      await db.saveContact(fresh);
    } else if (contact.peerUsername !== summary.peer.username) {
      await db.saveContact({ ...contact, peerUsername: summary.peer.username });
    }
    const finalContact = (await db.getContact(summary.chatId))!;
    const peerFingerprint = await fingerprintHexOf(summary.peerKeyBundle);
    const verification = resolveVerification(finalContact.pinnedFingerprint, peerFingerprint);

    const existing = this.state.chats.find((c) => c.summary.chatId === summary.chatId);
    return {
      summary,
      verification,
      peerFingerprint,
      peerBundle: summary.peerKeyBundle,
      contact: finalContact,
      messages: preserveMessages && existing ? existing.messages : [],
      messagesLoaded: preserveMessages && existing ? existing.messagesLoaded : false,
      preview: preserveMessages && existing ? existing.preview : undefined,
    };
  }

  async startChatWith(username: string): Promise<{ chatId?: string; error?: string }> {
    const res = await api.startChat(username);
    if (!res.ok) return { error: res.error };
    const existing = this.state.chats.find((c) => c.summary.chatId === res.data.chat.chatId);
    if (!existing) {
      const chatState = await this.buildChatState(res.data.chat, false);
      this.patch({ chats: [...this.state.chats, chatState] });
    }
    return { chatId: res.data.chat.chatId };
  }

  private async refreshPreview(chatId: string): Promise<void> {
    const chat = this.state.chats.find((c) => c.summary.chatId === chatId);
    if (!chat) return;
    const locals = await db.getChatMessages(chatId);
    if (locals.length === 0) {
      await this.patchChat(chatId, { preview: undefined });
      return;
    }
    const raw: RawDisplayMessage[] = [];
    for (const m of locals) {
      raw.push(await this.toDisplayMessage(m, chat));
    }
    const folded = foldDisplayMessages(raw);
    const latest = folded[folded.length - 1];
    if (!latest) {
      await this.patchChat(chatId, { preview: undefined });
      return;
    }
    const previewText = latest.payload ? previewTextForPayload(latest.payload) : latest.plaintext;
    await this.patchChat(chatId, {
      preview: { text: previewText, at: latest.clientSentAt, direction: latest.direction },
    });
  }

  private async patchChat(chatId: string, partial: Partial<ChatState>): Promise<void> {
    this.patch({
      chats: this.state.chats.map((c) => (c.summary.chatId === chatId ? { ...c, ...partial } : c)),
    });
  }

  setActiveChat(chatId: string | null): void {
    this.activeChatId = chatId;
  }

  async openChat(chatId: string): Promise<void> {
    this.activeChatId = chatId;
    this.clearUnread(chatId);
    const chat = this.state.chats.find((c) => c.summary.chatId === chatId);
    if (!chat || !this.keys || !this.state.user) return;

    const fresh = await api.peerKeyBundle(chatId);
    if (fresh.ok) {
      const fp = await fingerprintHexOf(fresh.data.keyBundle);
      const verification = resolveVerification(chat.contact?.pinnedFingerprint ?? null, fp);
      await this.patchChat(chatId, {
        peerBundle: fresh.data.keyBundle,
        peerFingerprint: fp,
        verification,
      });
    }

    const locals = await db.getChatMessages(chatId);
    const display: RawDisplayMessage[] = [];
    const activeChat = this.state.chats.find((c) => c.summary.chatId === chatId)!;
    for (const m of locals) {
      display.push(await this.toDisplayMessage(m, activeChat));
    }
    await this.patchChat(chatId, { messages: foldDisplayMessages(display), messagesLoaded: true });

    // Emit read receipts for incoming messages when viewing verified chat
    if (activeChat.verification === 'verified') {
      const incomingIds = locals.filter((m) => m.direction === 'in').slice(-30).map((m) => m.messageId);
      if (incomingIds.length > 0) {
        this.socket?.emit('chat:read', { chatId, messageIds: incomingIds });
      }
      void this.syncReadReceipts(chatId);
    }
  }

  private async toDisplayMessage(m: LocalMessage, chat: ChatState): Promise<RawDisplayMessage> {
    let plaintext = this.plaintextCache.get(m.messageId) ?? null;
    if (!plaintext) {
      plaintext = await this.decryptLocalCopy(m, chat);
      if (plaintext) this.plaintextCache.set(m.messageId, plaintext);
    }
    const payload = plaintext !== null ? decodeMessagePayload(plaintext) : null;
    return {
      messageId: m.messageId,
      direction: m.direction,
      senderId: m.senderId,
      plaintext: payload?.kind === 'text' ? payload.text : plaintext,
      payload,
      clientSentAt: m.envelope.clientSentAt,
      sendState: m.sendState,
      acceptedAt: m.acceptedAt,
      readAt: m.readAt,
    };
  }

  private async decryptLocalCopy(m: LocalMessage, chat: ChatState): Promise<string | null> {
    if (!this.keys || !this.state.user) return null;
    const fp = m.direction === 'out' ? chat.peerFingerprint : await fingerprintHexOf(chat.peerBundle);
    const outcome = await decryptFromPeer(
      this.keys,
      this.state.user.id,
      chat.summary.peer.id,
      chat.peerBundle,
      fp,
      m.envelope,
    );
    return outcome.ok ? outcome.plaintext : null;
  }

  /* -------------------------------------------------------------- */
  /* verification                                                    */
  /* -------------------------------------------------------------- */

  async safetyCodeFor(chatId: string): Promise<string | null> {
    const chat = this.state.chats.find((c) => c.summary.chatId === chatId);
    if (!chat || !this.ownBundle) return null;
    return computeSafetyCode(this.ownBundle, chat.peerBundle);
  }

  async confirmVerification(chatId: string): Promise<void> {
    const chat = this.state.chats.find((c) => c.summary.chatId === chatId);
    if (!chat) return;
    const contact: ContactRecord = {
      ...(chat.contact ?? {
        chatId,
        peerId: chat.summary.peer.id,
        peerUsername: chat.summary.peer.username,
        verifiedAt: null,
      }),
      pinnedFingerprint: chat.peerFingerprint,
      verifiedAt: Date.now(),
    };
    await db.saveContact(contact);
    await this.patchChat(chatId, { contact, verification: 'verified' });
  }

  /* -------------------------------------------------------------- */
  /* invites                                                         */
  /* -------------------------------------------------------------- */

  async createInvite(): Promise<void> {
    const res = await api.createInvite();
    if (res.ok) this.patch({ inviteToken: res.data.token, inviteExpiresAt: res.data.expiresAt });
  }

  clearInvite(): void {
    this.patch({ inviteToken: null, inviteExpiresAt: null });
  }

  async acceptInvite(token: string): Promise<{ ok: boolean; error?: string }> {
    const res = await api.acceptInvite(token);
    if (!res.ok) return { ok: false, error: res.error };
    await this.refreshChats();
    return { ok: true };
  }

  /* -------------------------------------------------------------- */
  /* realtime (Socket.IO)                                            */
  /* -------------------------------------------------------------- */

  watchMediaReceipt(mediaId: string, kind: 'view' | 'listen', onReceipt: () => void): () => void {
    const socket = this.socket;
    const eventName = kind === 'view' ? 'media:viewed' : 'media:listened';
    let watching = true;
    const update = async () => {
      const result = await (kind === 'view' ? api.mediaViewStatus(mediaId) : api.mediaListenStatus(mediaId));
      if (!watching || !result.ok) return;
      if ('opened' in result.data ? result.data.opened : result.data.listened) onReceipt();
    };
    const handleReceipt = (event: Parameters<ServerToClientEvents[typeof eventName]>[0]) => {
      if (event.mediaId === mediaId) onReceipt();
    };

    socket?.on(eventName, handleReceipt);
    socket?.on('connect', update);
    void update();
    return () => {
      watching = false;
      socket?.off(eventName, handleReceipt);
      socket?.off('connect', update);
    };
  }

  recordMediaListen(mediaId: string): void {
    const pending = this.pendingMediaListens;
    pending.add(mediaId);
    void api.recordMediaListen(mediaId).then((result) => {
      if (result.ok || (result.status >= 400 && result.status < 500)) pending.delete(mediaId);
    });
  }

  private connectSocket(): void {
    if (this.socket) return;
    const socket = io({
      path: '/socket.io',
      transports: ['polling', 'websocket'],
      reconnection: true,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 5000,
    });
    this.socket = socket;

    socket.on('connect', () => {
      this.patch({ socketConnected: true });
      void this.catchUpPending();
      void this.catchUpPendingGroupMessages();
      void this.refreshChats();
      void this.refreshGroups();
      void this.refreshCallHistory();
      void this.retryUnsent();
      for (const mediaId of this.pendingMediaListens) this.recordMediaListen(mediaId);
      const activeChat = this.state.chats.find((chat) => chat.summary.chatId === this.activeChatId);
      if (activeChat?.verification === 'verified') void this.syncReadReceipts(activeChat.summary.chatId);
    });
    socket.on('disconnect', () => this.patch({ socketConnected: false }));

    socket.on('message:new', (payload: { envelope: Envelope; acceptedAt: string }) => {
      void this.processIncoming(payload.envelope, payload.acceptedAt);
    });
    socket.on('message:status', (status: RelayStatus) => {
      void this.applyRelayStatus(status);
    });
    socket.on('timelock:update', (event: TimeLockEvent) => {
      void this.handleTimeLockEvent(event);
    });

    // Read receipts
    socket.on('chat:read', ({ chatId, messageIds, readAt }: Parameters<ServerToClientEvents['chat:read']>[0]) => {
      void this.applyReadReceipts(chatId, messageIds.map((messageId) => ({ messageId, readAt })));
    });

    // Presence
    socket.on('presence:snapshot', (payload: { onlineUserIds: string[]; lastSeen: Record<string, string> }) => {
      const next: Record<string, PresenceInfo> = {};
      for (const [uid, ts] of Object.entries(payload.lastSeen)) {
        next[uid] = { online: false, lastSeenAt: ts };
      }
      for (const uid of payload.onlineUserIds) {
        next[uid] = { online: true, lastSeenAt: null };
      }
      this.patch({ presence: next });
    });
    socket.on('presence:update', (payload: { userId: string; online: boolean; lastSeenAt: string | null }) => {
      const typingByChat = { ...this.state.typingByChat };
      if (!payload.online) {
        for (const [chatId, entries] of Object.entries(typingByChat)) {
          typingByChat[chatId] = entries.filter((entry) => entry.userId !== payload.userId);
        }
      }
      this.patch({
        typingByChat,
        presence: {
          ...this.state.presence,
          [payload.userId]: { online: payload.online, lastSeenAt: payload.lastSeenAt },
        },
      });
    });
    socket.on('presence:setting', ({ stealthMode }) => {
      const user = this.state.user;
      if (user && user.stealthMode !== stealthMode) this.patch({ user: { ...user, stealthMode } });
    });

    // Typing indicators
    socket.on(
      'typing:update',
      (payload: { chatId: string; isGroup: boolean; userId: string; username: string; typing: boolean }) => {
        const key = `${payload.chatId}:${payload.userId}`;
        const existingTimer = this.remoteTypingTimers.get(key);
        if (existingTimer) clearTimeout(existingTimer);

        const current = this.state.typingByChat[payload.chatId] ?? [];
        let updated: TypingEntry[];
        if (payload.typing) {
          updated = current.some((t) => t.userId === payload.userId)
            ? current
            : [...current, { userId: payload.userId, username: payload.username }];
          this.remoteTypingTimers.set(
            key,
            setTimeout(() => {
              const list = (this.state.typingByChat[payload.chatId] ?? []).filter((t) => t.userId !== payload.userId);
              this.patch({ typingByChat: { ...this.state.typingByChat, [payload.chatId]: list } });
            }, 4500),
          );
        } else {
          updated = current.filter((t) => t.userId !== payload.userId);
        }
        this.patch({ typingByChat: { ...this.state.typingByChat, [payload.chatId]: updated } });
      },
    );

    // Group events
    socket.on('group:updated', () => {
      void this.refreshGroups();
    });
    socket.on('group:key', (wrapped: WrappedSenderKey) => {
      void this.handleIncomingWrappedSenderKey(wrapped);
    });
    socket.on('group:message', (payload: { envelope: GroupEnvelope; acceptedAt: string }) => {
      void this.processIncomingGroupMessage(payload.envelope, payload.acceptedAt);
    });

    // WebRTC call signaling
    socket.on('call:offer', (payload: CallOfferPayload) => this.callManager.handleOffer(payload));
    socket.on('call:ringing', (payload: CallControlPayload) => this.callManager.handleRinging(payload));
    socket.on('call:answer', (payload: CallAnswerPayload) => void this.callManager.handleAnswer(payload));
    socket.on('call:ice', (payload: CallIcePayload) => void this.callManager.handleIce(payload));
    socket.on('call:reject', (payload: CallControlPayload) => this.callManager.handleRemoteReject(payload));
    socket.on('call:hangup', (payload: CallControlPayload) => this.callManager.handleRemoteHangup(payload));
    socket.on('call:history', (payload: { record: CallHistoryRecord }) => this.upsertCallHistory(payload.record));
  }

  /** Notify peer(s) that user is typing; automatically sends typing:stop after 2.5s idle. */
  notifyTyping(chatId: string, isGroup = false): void {
    if (!this.socket?.connected || this.state.user?.stealthMode) return;
    const key = `${isGroup ? 'g' : 'c'}:${chatId}`;
    if (!this.typingTimers.has(key)) {
      this.socket.emit('typing:start', { chatId, isGroup });
    } else {
      clearTimeout(this.typingTimers.get(key)!);
    }
    this.typingTimers.set(
      key,
      setTimeout(() => {
        this.typingTimers.delete(key);
        this.socket?.emit('typing:stop', { chatId, isGroup });
      }, 2500),
    );
  }

  stopTyping(chatId: string, isGroup = false): void {
    const key = `${isGroup ? 'g' : 'c'}:${chatId}`;
    const timer = this.typingTimers.get(key);
    if (timer) {
      clearTimeout(timer);
      this.typingTimers.delete(key);
      this.socket?.emit('typing:stop', { chatId, isGroup });
    }
  }

  private async syncReadReceipts(chatId: string): Promise<void> {
    const res = await api.readReceipts(chatId);
    if (res.ok) await this.applyReadReceipts(chatId, res.data.receipts);
  }

  private async applyReadReceipts(chatId: string, receipts: { messageId: string; readAt: string }[]): Promise<void> {
    if (receipts.length === 0) return;
    await db.saveReadReceipts(chatId, receipts);
    const chat = this.state.chats.find((c) => c.summary.chatId === chatId);
    if (!chat) return;
    const readTimes = new Map(receipts.map(({ messageId, readAt }) => [messageId, readAt]));
    const updatedMessages = chat.messages.map((m) => {
      const readAt = readTimes.get(m.messageId);
      return m.direction === 'out' && readAt && !m.readAt ? { ...m, sendState: 'read' as const, readAt } : m;
    });
    if (updatedMessages.some((message, index) => message !== chat.messages[index])) {
      await this.patchChat(chatId, { messages: updatedMessages });
    }
  }

  /* -------------------------------------------------------------- */
  /* WebRTC voice & video calls                                      */
  /* -------------------------------------------------------------- */

  private async refreshRtcConfig(): Promise<void> {
    const res = await api.rtcConfig();
    if (res.ok && res.data.iceServers.length > 0) {
      this.callManager.setIceServers(res.data.iceServers);
      this.rtcConfigLoaded = true;
    }
  }

  async refreshCallHistory(): Promise<void> {
    const res = await api.listCalls();
    if (!res.ok) return;
    const grouped: Record<string, CallHistoryRecord[]> = {};
    for (const rec of res.data.calls) {
      const list = grouped[rec.chatId] ?? [];
      list.push(rec);
      grouped[rec.chatId] = list;
    }
    this.patch({ callHistoryByChat: grouped });
  }

  private upsertCallHistory(record: CallHistoryRecord): void {
    const current = this.state.callHistoryByChat[record.chatId] ?? [];
    const idx = current.findIndex((c) => c.callId === record.callId);
    const next = idx >= 0 ? current.map((c, i) => (i === idx ? record : c)) : [...current, record];
    next.sort((a, b) => new Date(a.startedAt).getTime() - new Date(b.startedAt).getTime());
    this.patch({
      callHistoryByChat: {
        ...this.state.callHistoryByChat,
        [record.chatId]: next,
      },
    });
  }

  async startCall(chatId: string, kind: 'voice' | 'video'): Promise<void> {
    const chat = this.state.chats.find((c) => c.summary.chatId === chatId);
    if (!chat) return;
    if (!this.socket?.connected) {
      this.patch({
        call: {
          ...this.state.call,
          error: 'Not connected to server. Please wait a moment and try again.',
        },
      });
      return;
    }
    if (!this.rtcConfigLoaded) {
      await this.refreshRtcConfig();
    }
    await this.callManager.startCall(chatId, chat.summary.peer.id, chat.summary.peer.username, kind);
  }

  async acceptCall(): Promise<void> {
    if (!this.rtcConfigLoaded) {
      await this.refreshRtcConfig();
    }
    await this.callManager.acceptCall();
  }

  rejectCall(): void {
    this.callManager.rejectCall();
  }

  endCall(): void {
    this.callManager.endCall();
  }

  toggleCallMute(): void {
    this.callManager.toggleMute();
  }

  toggleCallCamera(): void {
    this.callManager.toggleCamera();
  }

  async switchCallCamera(): Promise<void> {
    await this.callManager.switchCamera();
  }

  clearCallError(): void {
    this.callManager.clearError();
  }

  /* -------------------------------------------------------------- */
  /* 1:1 receiving                                                   */
  /* -------------------------------------------------------------- */

  private async processIncoming(rawEnvelope: unknown, acceptedAt?: string): Promise<void> {
    if (!this.keys || !this.state.user) return;
    const env = rawEnvelope as Envelope;
    const chatId = env?.chatId;
    if (!chatId) return;

    let chat = this.state.chats.find((c) => c.summary.chatId === chatId);
    if (!chat) {
      await this.refreshChats();
      chat = this.state.chats.find((c) => c.summary.chatId === chatId);
      if (!chat) return;
    }

    const existing = await db.getMessage(chatId, env.messageId);
    if (existing) {
      await api.ack(env.messageId);
      return;
    }

    const outcome = await decryptFromPeer(
      this.keys,
      this.state.user.id,
      env.senderId,
      chat.peerBundle,
      chat.peerFingerprint,
      rawEnvelope,
    );
    if (!outcome.ok) {
      console.warn('[cipherchat] rejected incoming ciphertext:', outcome.reason);
      return;
    }

    const local: LocalMessage = {
      chatId,
      messageId: env.messageId,
      direction: 'in',
      senderId: env.senderId,
      envelope: env,
      localSavedAt: Date.now(),
      sendState: null,
      acceptedAt: acceptedAt ?? null,
    };
    await db.saveMessage(local);
    this.plaintextCache.set(env.messageId, outcome.plaintext);

    await api.ack(env.messageId);

    const chatNow = this.state.chats.find((c) => c.summary.chatId === chatId);
    const decodedIncoming = decodeMessagePayload(outcome.plaintext);
    if (chatNow?.messagesLoaded) {
      const display = await this.toDisplayMessage(local, chatNow);
      await this.patchChat(chatId, { messages: foldDisplayMessages([...chatNow.messages, display]) });
    }
    if (!isControlPayload(decodedIncoming)) {
      const preview = previewTextForPayload(decodedIncoming);
      this.bumpUnread(chatId, chatNow?.summary.peer.username ?? 'CipherChat', preview);
    }
    void this.refreshPreview(chatId);

    // If user currently has this chat open, send read receipt immediately
    if (this.activeChatId === chatId && chatNow?.verification === 'verified') {
      this.socket?.emit('chat:read', { chatId, messageIds: [env.messageId] });
    }
  }

  private async catchUpPending(): Promise<void> {
    if (!this.keys) return;
    const res = await api.pending();
    if (!res.ok) return;
    for (const p of res.data.messages) {
      await this.processIncoming(p.envelope, p.acceptedAt);
    }
  }

  /* -------------------------------------------------------------- */
  /* 1:1 sending (text + encrypted media/files)                      */
  /* -------------------------------------------------------------- */

  async send(chatId: string, plaintext: string, replyToId?: string, sensitive?: boolean): Promise<{ ok: boolean; error?: string }> {
    const text = plaintext.trim();
    if (!text) return { ok: false, error: 'empty' };
    this.stopTyping(chatId, false);
    return this.sendRawPayload(
      chatId,
      replyToId || sensitive ? encodeTextPayload(text, replyToId, sensitive) : text,
    );
  }

  async editMessage(chatId: string, messageId: string, newText: string): Promise<{ ok: boolean; error?: string }> {
    const trimmed = newText.trim();
    if (!trimmed) return { ok: false, error: 'empty' };
    return this.sendRawPayload(chatId, encodeEditPayload(messageId, trimmed));
  }

  async deleteMessage(chatId: string, messageId: string): Promise<{ ok: boolean; error?: string }> {
    const chat = this.state.chats.find((c) => c.summary.chatId === chatId);
    const target = chat?.messages.find((m) => m.messageId === messageId);
    if (target && target.direction === 'out') {
      void this.sendRawPayload(chatId, encodeDeletePayload(messageId));
    }
    await db.deleteMessage(chatId, messageId);
    if (chat?.messagesLoaded) {
      await this.patchChat(chatId, {
        messages: chat.messages.filter((m) => m.messageId !== messageId),
      });
    }
    void this.refreshPreview(chatId);
    return { ok: true };
  }

  async toggleReaction(chatId: string, messageId: string, emoji: string): Promise<{ ok: boolean; error?: string }> {
    const user = this.state.user;
    const chat = this.state.chats.find((c) => c.summary.chatId === chatId);
    if (!user || !chat) return { ok: false, error: 'not_ready' };
    const target = chat.messages.find((m) => m.messageId === messageId);
    const hasReacted = (target?.reactions?.[emoji] ?? []).includes(user.id);
    const action = hasReacted ? 'remove' : 'add';
    return this.sendRawPayload(chatId, encodeReactionPayload(messageId, emoji, action));
  }

  async sendContextLocked(
    chatId: string,
    question: string,
    answer: string,
    content: { kind: 'text'; text: string } | { kind: 'media'; file: File; caption?: string },
    replyToId?: string,
  ): Promise<{ ok: boolean; error?: string }> {
    const q = question.trim();
    const a = answer.trim();
    if (!q || !a) return { ok: false, error: 'invalid_input' };
    const chat = this.state.chats.find((c) => c.summary.chatId === chatId);
    if (!chat || !this.keys || !this.state.user) return { ok: false, error: 'not_ready' };
    if (chat.verification !== 'verified') return { ok: false, error: 'unverified' };

    let innerPlaintext: string;
    let meta: { lockedKind: 'text' | 'media'; fileName?: string; mimeType?: string; size?: number };

    if (content.kind === 'text') {
      const text = content.text.trim();
      if (!text) return { ok: false, error: 'empty' };
      innerPlaintext = JSON.stringify({ kind: 'text', text });
      meta = { lockedKind: 'text' };
    } else {
      const file = content.file;
      if (file.size === 0) return { ok: false, error: 'empty_file' };
      if (file.size > MAX_MEDIA_BYTES) return { ok: false, error: 'file_too_large' };
      const rawBytes = new Uint8Array(await file.arrayBuffer());
      const encrypted = await encryptMediaBytes(rawBytes);
      const uploaded = await api.uploadMedia({ chatId }, encrypted.ciphertext, false);
      if (!uploaded.ok) return { ok: false, error: uploaded.error };
      innerPlaintext = JSON.stringify({
        kind: 'media',
        mediaId: uploaded.data.mediaId,
        fileName: file.name || 'document',
        mimeType: file.type || 'application/octet-stream',
        size: file.size,
        keyB64: encrypted.keyB64,
        ivB64: encrypted.ivB64,
        sha256B64: encrypted.sha256B64,
        caption: content.caption?.trim() || undefined,
      });
      meta = {
        lockedKind: 'media',
        fileName: file.name || 'document',
        mimeType: file.type || 'application/octet-stream',
        size: file.size,
      };
    }

    const locked = await encryptContextLockedPayload(innerPlaintext, a);
    const payloadJson = encodeContextLockedPayload({
      question: q,
      ...locked,
      ...meta,
      ...(replyToId ? { replyToId } : {}),
    });
    return this.sendRawPayload(chatId, payloadJson);
  }

  async sendTimeLocked(
    chatId: string,
    plaintext: string,
    unlockAtIso: string,
    expiresAtIso?: string | null,
    replyToId?: string,
    sensitive?: boolean,
  ): Promise<{ ok: boolean; error?: string }> {
    const text = plaintext.trim();
    if (!text) return { ok: false, error: 'empty' };
    const chat = this.state.chats.find((c) => c.summary.chatId === chatId);
    if (!chat || !this.keys || !this.state.user) return { ok: false, error: 'not_ready' };
    if (chat.verification !== 'verified') return { ok: false, error: 'unverified' };

    const rawPayload = encodeTextPayload(text, replyToId, sensitive);
    const envelope = await encryptForPeer(
      this.keys,
      this.state.user.id,
      chat.peerBundle,
      chat.summary.peer.id,
      chat.peerFingerprint,
      chatId,
      rawPayload,
    );
    const res = await api.createTimeLock(chatId, envelope, unlockAtIso, expiresAtIso);
    if (!res.ok) return { ok: false, error: res.error };

    this.plaintextCache.set(envelope.messageId, rawPayload);
    const current = this.state.timeLocksByChat[chatId] ?? [];
    this.patch({
      timeLocksByChat: {
        ...this.state.timeLocksByChat,
        [chatId]: [...current.filter((t) => t.messageId !== res.data.timeLock.messageId), res.data.timeLock],
      },
    });
    return { ok: true };
  }

  async refreshTimeLocks(): Promise<void> {
    if (!this.keys || !this.state.user) return;
    const res = await api.listTimeLocks();
    if (!res.ok) return;
    const grouped: Record<string, TimeLockRecord[]> = {};
    for (const tl of res.data.timeLocks) {
      if (tl.envelope && !this.plaintextCache.has(tl.messageId)) {
        const chat = this.state.chats.find((c) => c.summary.chatId === tl.chatId);
        if (chat) {
          const outcome = await decryptFromPeer(
            this.keys,
            this.state.user.id,
            chat.summary.peer.id,
            chat.peerBundle,
            chat.peerFingerprint,
            tl.envelope,
          );
          if (outcome.ok) this.plaintextCache.set(tl.messageId, outcome.plaintext);
        }
      }
      const list = grouped[tl.chatId] ?? [];
      list.push(tl);
      grouped[tl.chatId] = list;
    }
    this.patch({ timeLocksByChat: grouped });
  }

  async openTimeLocked(chatId: string, messageId: string): Promise<{ ok: boolean; error?: string; plaintext?: string }> {
    const chat = this.state.chats.find((c) => c.summary.chatId === chatId);
    if (!chat || !this.keys || !this.state.user) return { ok: false, error: 'not_ready' };
    const res = await api.openTimeLock(messageId);
    if (!res.ok) {
      if (res.error === 'expired') void this.refreshTimeLocks();
      return { ok: false, error: res.error };
    }
    const outcome = await decryptFromPeer(
      this.keys,
      this.state.user.id,
      chat.summary.peer.id,
      chat.peerBundle,
      chat.peerFingerprint,
      res.data.envelope,
    );
    if (outcome.ok) {
      this.plaintextCache.set(messageId, outcome.plaintext);
    }
    const current = this.state.timeLocksByChat[chatId] ?? [];
    this.patch({
      timeLocksByChat: {
        ...this.state.timeLocksByChat,
        [chatId]: current.map((t) => (t.messageId === messageId ? res.data.timeLock : t)),
      },
    });
    return { ok: true, plaintext: outcome.ok ? outcome.plaintext : undefined };
  }

  getCachedPlaintext(messageId: string): string | null {
    return this.plaintextCache.get(messageId) ?? null;
  }

  private async handleTimeLockEvent(event: TimeLockEvent): Promise<void> {
    await this.refreshTimeLocks();
    const userId = this.state.user?.id;
    if (!userId) return;
    if (event.event === 'opened' && event.openedAt && event.senderId === userId) {
      const formatted = new Date(event.openedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      const text = `Your message was opened at ${formatted}.`;
      const alert: TimeLockAlert = { id: newUuid(), chatId: event.chatId, messageId: event.messageId, text, at: Date.now() };
      this.patch({ timeLockAlerts: [alert, ...this.state.timeLockAlerts].slice(0, 10) });
      if (this.state.notifications.timeLockAlerts) {
        if (this.state.notifications.soundEnabled) playNotificationTone();
        if (this.state.notifications.desktopEnabled) showDesktopNotification('Time-Locked Message Opened', text);
      }
    } else if (event.event === 'expired' && event.senderId === userId) {
      const text = 'Message not opened before expiry.';
      const alert: TimeLockAlert = { id: newUuid(), chatId: event.chatId, messageId: event.messageId, text, at: Date.now() };
      this.patch({ timeLockAlerts: [alert, ...this.state.timeLockAlerts].slice(0, 10) });
      if (this.state.notifications.timeLockAlerts) {
        if (this.state.notifications.soundEnabled) playNotificationTone();
        if (this.state.notifications.desktopEnabled) showDesktopNotification('Time-Locked Message Expired', text);
      }
    } else if (event.event === 'created' && event.senderId !== userId) {
      const chat = this.state.chats.find((c) => c.summary.chatId === event.chatId);
      this.bumpUnread(event.chatId, chat?.summary.peer.username ?? 'CipherChat', 'Time-locked message');
    }
  }

  async sendMedia(chatId: string, file: File, caption?: string, replyToId?: string, viewOnce?: ViewOnce, durationSeconds?: number, sensitive?: boolean): Promise<{ ok: boolean; error?: string }> {
    const chat = this.state.chats.find((c) => c.summary.chatId === chatId);
    if (!chat || !this.keys || !this.state.user) return { ok: false, error: 'not_ready' };
    if (chat.verification !== 'verified') return { ok: false, error: 'unverified' };
    if (file.size === 0) return { ok: false, error: 'empty_file' };
    if (file.size > MAX_MEDIA_BYTES) return { ok: false, error: 'file_too_large' };

    const rawBytes = new Uint8Array(await file.arrayBuffer());
    const encrypted = await encryptMediaBytes(rawBytes);
    const uploaded = await api.uploadMedia({ chatId }, encrypted.ciphertext, !!viewOnce);
    if (!uploaded.ok) return { ok: false, error: uploaded.error };

    const payloadJson = encodeMediaPayload({
      mediaId: uploaded.data.mediaId,
      fileName: file.name || 'attachment',
      mimeType: file.type || 'application/octet-stream',
      size: file.size,
      keyB64: encrypted.keyB64,
      ivB64: encrypted.ivB64,
      sha256B64: encrypted.sha256B64,
      caption: caption?.trim() || undefined,
      replyToId,
      viewOnce,
      durationSeconds,
      ...(sensitive ? { sensitive: true } : {}),
    });

    return this.sendRawPayload(chatId, payloadJson);
  }

  private async sendRawPayload(chatId: string, rawPayload: string): Promise<{ ok: boolean; error?: string }> {
    const chat = this.state.chats.find((c) => c.summary.chatId === chatId);
    if (!chat || !this.keys || !this.state.user) return { ok: false, error: 'not_ready' };
    if (chat.verification !== 'verified') return { ok: false, error: 'unverified' };

    const envelope = await encryptForPeer(
      this.keys,
      this.state.user.id,
      chat.peerBundle,
      chat.summary.peer.id,
      chat.peerFingerprint,
      chatId,
      rawPayload,
    );

    const local: LocalMessage = {
      chatId,
      messageId: envelope.messageId,
      direction: 'out',
      senderId: this.state.user.id,
      envelope,
      localSavedAt: Date.now(),
      sendState: 'sending',
      acceptedAt: null,
    };
    await db.saveMessage(local);
    this.plaintextCache.set(envelope.messageId, rawPayload);
    await this.appendDisplay(chatId, local);

    const backoff = [500, 1000, 2000, 4000, 8000];
    for (let attempt = 0; attempt < backoff.length; attempt++) {
      const res = await api.sendMessage(chatId, envelope);
      if (res.ok) {
        await db.updateSendState(chatId, envelope.messageId, 'queued', res.data.acceptedAt);
        await this.updateDisplaySendState(chatId, envelope.messageId, 'queued', res.data.acceptedAt);
        return { ok: true };
      }
      if (res.status === 409 || res.status === 403 || res.status === 400) break;
      await new Promise((r) => setTimeout(r, backoff[attempt]));
    }
    await db.updateSendState(chatId, envelope.messageId, 'failed');
    await this.updateDisplaySendState(chatId, envelope.messageId, 'failed');
    return { ok: false, error: 'send_failed' };
  }

  private async retryUnsent(): Promise<void> {
    for (const chat of this.state.chats) {
      for (const m of chat.messages) {
        if (m.direction === 'out' && (m.sendState === 'sending' || m.sendState === 'failed')) {
          const local = await db.getMessage(chat.summary.chatId, m.messageId);
          if (!local) continue;
          const res = await api.sendMessage(chat.summary.chatId, local.envelope);
          if (res.ok) {
            await db.updateSendState(chat.summary.chatId, m.messageId, 'queued', res.data.acceptedAt);
            await this.updateDisplaySendState(chat.summary.chatId, m.messageId, 'queued', res.data.acceptedAt);
          }
        }
      }
    }
  }

  async retrySend(chatId: string, messageId: string): Promise<void> {
    const local = await db.getMessage(chatId, messageId);
    if (!local) return;
    await db.updateSendState(chatId, messageId, 'sending');
    await this.updateDisplaySendState(chatId, messageId, 'sending');
    const res = await api.sendMessage(chatId, local.envelope);
    if (res.ok) {
      await db.updateSendState(chatId, messageId, 'queued', res.data.acceptedAt);
      await this.updateDisplaySendState(chatId, messageId, 'queued', res.data.acceptedAt);
    } else {
      await db.updateSendState(chatId, messageId, 'failed');
      await this.updateDisplaySendState(chatId, messageId, 'failed');
    }
  }

  private async appendDisplay(chatId: string, local: LocalMessage): Promise<void> {
    const chat = this.state.chats.find((c) => c.summary.chatId === chatId);
    if (!chat) return;
    if (!chat.messagesLoaded) await this.openChat(chatId);
    const fresh = this.state.chats.find((c) => c.summary.chatId === chatId)!;
    if (fresh.messages.some((m) => m.messageId === local.messageId)) return;
    const display = await this.toDisplayMessage(local, fresh);
    await this.patchChat(chatId, { messages: foldDisplayMessages([...fresh.messages, display]) });
    void this.refreshPreview(chatId);
  }

  private async updateDisplaySendState(
    chatId: string,
    messageId: string,
    sendState: SendState,
    acceptedAt?: string | null,
  ): Promise<void> {
    const chat = this.state.chats.find((c) => c.summary.chatId === chatId);
    if (!chat) return;
    await this.patchChat(chatId, {
      messages: chat.messages.map((m) =>
        m.messageId === messageId
          ? { ...m, sendState: m.sendState === 'read' ? m.sendState : sendState, acceptedAt: acceptedAt !== undefined ? acceptedAt : m.acceptedAt }
          : m,
      ),
    });
  }

  private async applyRelayStatus(status: RelayStatus): Promise<void> {
    for (const chat of this.state.chats) {
      const msg = chat.messages.find((m) => m.messageId === status.messageId);
      if (msg && msg.sendState !== 'read') {
        const sendState: SendState =
          status.state === 'delivered' ? 'delivered' : status.state === 'expired' ? 'expired' : 'queued';
        await db.updateSendState(chat.summary.chatId, status.messageId, sendState);
        await this.updateDisplaySendState(chat.summary.chatId, status.messageId, sendState);
      }
    }
  }

  /* -------------------------------------------------------------- */
  /* E2EE Group Chats (Sender Keys)                                  */
  /* -------------------------------------------------------------- */

  async refreshGroups(): Promise<void> {
    if (!this.keys) return;
    const res = await api.groups();
    if (!res.ok) return;
    const groups: GroupState[] = res.data.groups.map((summary) => {
      const existing = this.state.groups.find((g) => g.summary.groupId === summary.groupId);
      return {
        summary,
        messages: existing ? existing.messages : [],
        messagesLoaded: existing ? existing.messagesLoaded : false,
        preview: existing ? existing.preview : undefined,
      };
    });
    this.patch({ groups });
    for (const g of groups) {
      void this.syncGroupKeys(g.summary);
      void this.refreshGroupPreview(g.summary.groupId);
    }
  }

  async createGroup(name: string, memberUsernames: string[]): Promise<{ groupId?: string; error?: string }> {
    const res = await api.createGroup(name, memberUsernames);
    if (!res.ok) return { error: res.error };
    const summary = res.data.group;
    await this.refreshGroups();
    await this.ensureOwnSenderKeyDistributed(summary);
    return { groupId: summary.groupId };
  }

  async addGroupMember(groupId: string, username: string): Promise<{ ok: boolean; error?: string }> {
    const res = await api.addGroupMember(groupId, username);
    if (!res.ok) return { ok: false, error: res.error };
    await this.refreshGroups();
    await this.ensureOwnSenderKeyDistributed(res.data.group);
    return { ok: true };
  }

  async leaveGroup(groupId: string): Promise<{ ok: boolean; error?: string }> {
    const res = await api.leaveGroup(groupId);
    if (!res.ok) return { ok: false, error: res.error };
    this.patch({ groups: this.state.groups.filter((g) => g.summary.groupId !== groupId) });
    return { ok: true };
  }

  private async patchGroup(groupId: string, partial: Partial<GroupState>): Promise<void> {
    this.patch({
      groups: this.state.groups.map((g) => (g.summary.groupId === groupId ? { ...g, ...partial } : g)),
    });
  }

  /** Ensure our own Sender Key exists locally and is wrapped & uploaded for every current member. */
  private async ensureOwnSenderKeyDistributed(group: GroupSummary): Promise<{ keyRaw: Uint8Array; keyVersion: number }> {
    const ownId = this.state.user!.id;
    let stored = await db.getLatestSenderKeyFor(group.groupId, ownId);
    let keyRaw: Uint8Array;
    let keyVersion: number;
    if (stored) {
      keyRaw = base64ToBytes(stored.keyB64);
      keyVersion = stored.keyVersion;
    } else {
      keyRaw = generateSenderKey();
      keyVersion = 1;
      stored = {
        groupId: group.groupId,
        senderId: ownId,
        keyVersion,
        keyB64: bytesToBase64(keyRaw),
        createdAt: Date.now(),
      };
      await db.saveGroupSenderKey(stored);
    }

    const wrappedBatch: { recipientId: string; keyVersion: number; ivB64: string; ctB64: string }[] = [];
    for (const member of group.members) {
      if (member.user.id === ownId) continue;
      if (!(await verifyKeyBundle(member.keyBundle))) continue;
      const memberPub = await importEcdhPublicKey(member.keyBundle.ecdhPub);
      const wrapped = await wrapSenderKeyForMember(
        this.keys!.ecdh.privateKey,
        memberPub,
        group.groupId,
        ownId,
        member.user.id,
        keyRaw,
      );
      wrappedBatch.push({ recipientId: member.user.id, keyVersion, ...wrapped });
    }
    if (wrappedBatch.length > 0) {
      await api.uploadGroupKeys(group.groupId, wrappedBatch);
    }
    return { keyRaw, keyVersion };
  }

  /** Fetch and unwrap all members' wrapped sender keys addressed to us. */
  private async syncGroupKeys(group: GroupSummary): Promise<void> {
    if (!this.keys || !this.state.user) return;
    const res = await api.getGroupKeys(group.groupId);
    if (!res.ok) return;
    for (const k of res.data.keys) {
      await this.unwrapAndStoreSenderKey(group, k);
    }
  }

  private async handleIncomingWrappedSenderKey(wrapped: WrappedSenderKey): Promise<void> {
    let group = this.state.groups.find((g) => g.summary.groupId === wrapped.groupId);
    if (!group) {
      await this.refreshGroups();
      group = this.state.groups.find((g) => g.summary.groupId === wrapped.groupId);
    }
    if (!group) return;
    await this.unwrapAndStoreSenderKey(group.summary, wrapped);
  }

  private async unwrapAndStoreSenderKey(group: GroupSummary, wrapped: WrappedSenderKey): Promise<Uint8Array | null> {
    if (!this.keys || !this.state.user) return null;
    const existing = await db.getGroupSenderKey(wrapped.groupId, wrapped.senderId, wrapped.keyVersion);
    if (existing) return base64ToBytes(existing.keyB64);

    const senderMember = group.members.find((m) => m.user.id === wrapped.senderId);
    if (!senderMember) return null;
    if (!(await verifyKeyBundle(senderMember.keyBundle))) return null;
    try {
      const senderPub = await importEcdhPublicKey(senderMember.keyBundle.ecdhPub);
      const raw = await unwrapSenderKeyFromMember(
        this.keys.ecdh.privateKey,
        senderPub,
        wrapped.groupId,
        wrapped.senderId,
        this.state.user.id,
        { ivB64: wrapped.ivB64, ctB64: wrapped.ctB64 },
      );
      await db.saveGroupSenderKey({
        groupId: wrapped.groupId,
        senderId: wrapped.senderId,
        keyVersion: wrapped.keyVersion,
        keyB64: bytesToBase64(raw),
        createdAt: Date.now(),
      });
      return raw;
    } catch {
      return null;
    }
  }

  async openGroup(groupId: string): Promise<void> {
    this.activeChatId = groupId;
    this.clearUnread(groupId);
    const group = this.state.groups.find((g) => g.summary.groupId === groupId);
    if (!group || !this.keys || !this.state.user) return;

    await this.syncGroupKeys(group.summary);
    const locals = await db.getGroupMessages(groupId);
    const display: RawDisplayMessage[] = [];
    for (const m of locals) {
      display.push(await this.toGroupDisplayMessage(m, group.summary));
    }
    await this.patchGroup(groupId, { messages: foldDisplayMessages(display), messagesLoaded: true });
  }

  private async toGroupDisplayMessage(m: LocalGroupMessage, group: GroupSummary): Promise<RawDisplayMessage> {
    let plaintext = this.plaintextCache.get(m.messageId) ?? null;
    if (!plaintext) {
      const storedKey = await db.getGroupSenderKey(m.groupId, m.senderId, m.keyVersion);
      if (storedKey) {
        try {
          plaintext = await decryptGroupMessage(base64ToBytes(storedKey.keyB64), m.envelope);
          this.plaintextCache.set(m.messageId, plaintext);
        } catch {
          plaintext = null;
        }
      }
    }
    const memberName =
      group.members.find((mem) => mem.user.id === m.senderId)?.user.username ?? m.senderUsername;
    const payload = plaintext !== null ? decodeMessagePayload(plaintext) : null;
    return {
      messageId: m.messageId,
      direction: m.direction,
      senderId: m.senderId,
      senderUsername: memberName,
      plaintext: payload?.kind === 'text' ? payload.text : plaintext,
      payload,
      clientSentAt: m.envelope.clientSentAt,
      sendState: m.sendState,
      acceptedAt: m.acceptedAt,
    };
  }

  private async refreshGroupPreview(groupId: string): Promise<void> {
    const group = this.state.groups.find((g) => g.summary.groupId === groupId);
    if (!group) return;
    const locals = await db.getGroupMessages(groupId);
    if (locals.length === 0) return;
    const latest = locals.reduce((a, b) => (a.envelope.clientSentAt >= b.envelope.clientSentAt ? a : b));
    const display = await this.toGroupDisplayMessage(latest, group.summary);
    const previewText = display.payload ? previewTextForPayload(display.payload) : display.plaintext;
    await this.patchGroup(groupId, {
      preview: {
        text: previewText,
        at: latest.envelope.clientSentAt,
        senderUsername: display.senderUsername ?? latest.senderUsername,
        direction: latest.direction,
      },
    });
  }

  async editGroupMessage(groupId: string, messageId: string, newText: string): Promise<{ ok: boolean; error?: string }> {
    const trimmed = newText.trim();
    if (!trimmed) return { ok: false, error: 'empty' };
    return this.sendGroupRawPayload(groupId, encodeEditPayload(messageId, trimmed));
  }

  async deleteGroupMessage(groupId: string, messageId: string): Promise<{ ok: boolean; error?: string }> {
    const group = this.state.groups.find((g) => g.summary.groupId === groupId);
    const target = group?.messages.find((m) => m.messageId === messageId);
    if (target && target.direction === 'out') {
      void this.sendGroupRawPayload(groupId, encodeDeletePayload(messageId));
    }
    await db.deleteGroupMessage(groupId, messageId);
    if (group?.messagesLoaded) {
      await this.patchGroup(groupId, {
        messages: group.messages.filter((m) => m.messageId !== messageId),
      });
    }
    void this.refreshGroupPreview(groupId);
    return { ok: true };
  }

  async toggleGroupReaction(groupId: string, messageId: string, emoji: string): Promise<{ ok: boolean; error?: string }> {
    const user = this.state.user;
    const group = this.state.groups.find((g) => g.summary.groupId === groupId);
    if (!user || !group) return { ok: false, error: 'not_ready' };
    const target = group.messages.find((m) => m.messageId === messageId);
    const hasReacted = (target?.reactions?.[emoji] ?? []).includes(user.id);
    return this.sendGroupRawPayload(groupId, encodeReactionPayload(messageId, emoji, hasReacted ? 'remove' : 'add'));
  }

  async sendGroup(groupId: string, text: string, replyToId?: string): Promise<{ ok: boolean; error?: string }> {
    const trimmed = text.trim();
    if (!trimmed) return { ok: false, error: 'empty' };
    this.stopTyping(groupId, true);
    return this.sendGroupRawPayload(groupId, replyToId ? encodeTextPayload(trimmed, replyToId) : trimmed);
  }

  async sendGroupMedia(groupId: string, file: File, caption?: string, replyToId?: string, viewOnce?: ViewOnce, durationSeconds?: number): Promise<{ ok: boolean; error?: string }> {
    const group = this.state.groups.find((g) => g.summary.groupId === groupId);
    if (!group || !this.keys || !this.state.user) return { ok: false, error: 'not_ready' };
    if (file.size === 0) return { ok: false, error: 'empty_file' };
    if (file.size > MAX_MEDIA_BYTES) return { ok: false, error: 'file_too_large' };

    const rawBytes = new Uint8Array(await file.arrayBuffer());
    const encrypted = await encryptMediaBytes(rawBytes);
    const uploaded = await api.uploadMedia({ groupId }, encrypted.ciphertext, !!viewOnce);
    if (!uploaded.ok) return { ok: false, error: uploaded.error };

    const payloadJson = encodeMediaPayload({
      mediaId: uploaded.data.mediaId,
      fileName: file.name || 'attachment',
      mimeType: file.type || 'application/octet-stream',
      size: file.size,
      keyB64: encrypted.keyB64,
      ivB64: encrypted.ivB64,
      sha256B64: encrypted.sha256B64,
      caption: caption?.trim() || undefined,
      replyToId,
      viewOnce,
      durationSeconds,
    });
    return this.sendGroupRawPayload(groupId, payloadJson);
  }

  private async sendGroupRawPayload(groupId: string, rawPayload: string): Promise<{ ok: boolean; error?: string }> {
    const group = this.state.groups.find((g) => g.summary.groupId === groupId);
    if (!group || !this.keys || !this.state.user) return { ok: false, error: 'not_ready' };

    const { keyRaw, keyVersion } = await this.ensureOwnSenderKeyDistributed(group.summary);
    const messageId = newUuid();
    const parts = { chatId: groupId, senderId: this.state.user.id, messageId, clientSentAt: Date.now() };
    const { iv, ciphertext } = await encryptGroupMessage(keyRaw, parts, rawPayload);
    const baseEnv = makeEnvelope({ ...parts, iv }, ciphertext);
    const env: GroupEnvelope = { ...baseEnv, keyVersion };

    const local: LocalGroupMessage = {
      groupId,
      messageId,
      direction: 'out',
      senderId: this.state.user.id,
      senderUsername: this.state.user.username,
      keyVersion,
      envelope: env,
      localSavedAt: Date.now(),
      sendState: 'sending',
      acceptedAt: null,
    };
    await db.saveGroupMessage(local);
    this.plaintextCache.set(messageId, rawPayload);

    const gNow = this.state.groups.find((g) => g.summary.groupId === groupId);
    if (gNow?.messagesLoaded) {
      const display = await this.toGroupDisplayMessage(local, gNow.summary);
      await this.patchGroup(groupId, { messages: foldDisplayMessages([...gNow.messages, display]) });
    }
    void this.refreshGroupPreview(groupId);

    const res = await api.sendGroupMessage(groupId, baseEnv, keyVersion);
    const finalState: SendState = res.ok ? 'delivered' : 'failed';
    await db.updateGroupMessageState(groupId, messageId, finalState, res.ok ? res.data.acceptedAt : null);
    const gAfter = this.state.groups.find((g) => g.summary.groupId === groupId);
    if (gAfter) {
      await this.patchGroup(groupId, {
        messages: gAfter.messages.map((m) => (m.messageId === messageId ? { ...m, sendState: finalState } : m)),
      });
    }
    return res.ok ? { ok: true } : { ok: false, error: res.error };
  }

  private async processIncomingGroupMessage(env: GroupEnvelope, acceptedAt?: string): Promise<void> {
    if (!this.keys || !this.state.user) return;
    const parsed = validateEnvelope(env);
    if (!parsed.ok) return;
    const groupId = env.chatId;

    let group = this.state.groups.find((g) => g.summary.groupId === groupId);
    if (!group) {
      await this.refreshGroups();
      group = this.state.groups.find((g) => g.summary.groupId === groupId);
      if (!group) return;
    }

    const existing = await db.getGroupMessage(groupId, env.messageId);
    if (existing) {
      await api.ackGroupMessage(env.messageId);
      return;
    }

    let senderKeyRec = await db.getGroupSenderKey(groupId, env.senderId, env.keyVersion);
    if (!senderKeyRec) {
      await this.syncGroupKeys(group.summary);
      senderKeyRec = await db.getGroupSenderKey(groupId, env.senderId, env.keyVersion);
    }
    if (!senderKeyRec) return;

    let plaintext: string;
    try {
      plaintext = await decryptGroupMessage(base64ToBytes(senderKeyRec.keyB64), env);
    } catch {
      console.warn('[cipherchat] rejected incoming group ciphertext');
      return;
    }

    const senderName =
      group.summary.members.find((m) => m.user.id === env.senderId)?.user.username ?? 'Member';
    const local: LocalGroupMessage = {
      groupId,
      messageId: env.messageId,
      direction: env.senderId === this.state.user.id ? 'out' : 'in',
      senderId: env.senderId,
      senderUsername: senderName,
      keyVersion: env.keyVersion,
      envelope: env,
      localSavedAt: Date.now(),
      sendState: null,
      acceptedAt: acceptedAt ?? null,
    };
    await db.saveGroupMessage(local);
    this.plaintextCache.set(env.messageId, plaintext);
    await api.ackGroupMessage(env.messageId);

    const gNow = this.state.groups.find((g) => g.summary.groupId === groupId);
    if (gNow?.messagesLoaded) {
      const display = await this.toGroupDisplayMessage(local, gNow.summary);
      await this.patchGroup(groupId, { messages: foldDisplayMessages([...gNow.messages, display]) });
    }
    void this.refreshGroupPreview(groupId);
  }

  private async catchUpPendingGroupMessages(): Promise<void> {
    if (!this.keys) return;
    const res = await api.pendingGroupMessages();
    if (!res.ok) return;
    for (const p of res.data.messages) {
      await this.processIncomingGroupMessage(p.envelope, p.acceptedAt);
    }
  }
}

export const controller = new Controller();
