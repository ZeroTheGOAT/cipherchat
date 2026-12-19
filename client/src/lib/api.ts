/**
 * REST client. Same-origin (Vite proxy in dev), cookies are first-party.
 * Never throws on HTTP errors — returns a typed result instead.
 */

import type {
  BlockedUser,
  CallHistoryRecord,
  RtcConfigResponse,
  DeviceSession,
  TimeLockRecord,
  WebAuthnCredentialInfo,
  ChatSummary,
  GroupSummary,
  InvitePreview,
  NetworkInfo,
  PendingGroupMessage,
  PendingMessage,
  PublicKeyBundle,
  RelayStatus,
  SendMessageResult,
  SessionUser,
  User,
  WrappedSenderKey,
} from '@relayview/shared/types';
import type { Envelope } from '@relayview/shared/envelope';

export type ApiResult<T> = { ok: true; data: T } | { ok: false; status: number; error: string };

async function call<T>(path: string, opts: { method?: string; body?: unknown; keepalive?: boolean } = {}): Promise<ApiResult<T>> {
  try {
    const res = await fetch(path, {
      method: opts.method ?? 'GET',
      headers: opts.body !== undefined ? { 'content-type': 'application/json' } : undefined,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      keepalive: opts.keepalive,
    });
    const text = await res.text();
    let json: Record<string, unknown> = {};
    try {
      json = JSON.parse(text);
    } catch {
      // non-json error page
    }
    if (!res.ok) {
      return { ok: false, status: res.status, error: typeof json['error'] === 'string' ? json['error'] : `http_${res.status}` };
    }
    return { ok: true, data: json as T };
  } catch {
    return { ok: false, status: 0, error: 'network_error' };
  }
}

export const api = {
  signup: (userId: string, username: string, password: string, keyBundle: PublicKeyBundle) =>
    call<{ user: SessionUser; recoveryKeys: string[] }>('/api/signup', { method: 'POST', body: { userId, username, password, keyBundle } }),
  recoverAccount: (username: string, recoveryKey: string, newPassword: string) =>
    call<{ user: SessionUser; remainingKeys: number }>('/api/recover', {
      method: 'POST',
      body: { username, recoveryKey, newPassword },
    }),
  regenerateRecoveryKeys: (password: string) =>
    call<{ recoveryKeys: string[]; remainingKeys: number }>('/api/me/recovery-keys/regenerate', {
      method: 'POST',
      body: { password },
    }),
  updatePrivacy: (patch: { stealthMode?: boolean; readReceiptsEnabled?: boolean; autoBlurImages?: boolean }) =>
    call<{ user: SessionUser }>('/api/me/privacy', { method: 'PATCH', body: patch }),
  listBlocked: () => call<{ blocked: BlockedUser[] }>('/api/me/blocked'),
  blockUser: (target: { userId?: string; username?: string }) =>
    call<{ blocked: BlockedUser }>('/api/me/blocked', { method: 'POST', body: target }),
  unblockUser: (userId: string) =>
    call<{ ok: boolean }>(`/api/me/blocked/${encodeURIComponent(userId)}`, { method: 'DELETE' }),
  listSessions: () => call<{ sessions: DeviceSession[] }>('/api/me/sessions'),
  revokeSession: (sessionId: string) =>
    call<{ ok: boolean }>(`/api/me/sessions/${encodeURIComponent(sessionId)}`, { method: 'DELETE' }),
  revokeOtherSessions: () =>
    call<{ ok: boolean; revoked: number }>('/api/me/sessions/revoke-others', { method: 'POST', body: {} }),
  webauthnListCredentials: () => call<{ credentials: WebAuthnCredentialInfo[] }>('/api/webauthn/credentials'),
  webauthnDeleteCredential: (id: string) =>
    call<{ ok: boolean }>(`/api/webauthn/credentials/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  webauthnRegisterOptions: () =>
    call<{
      challenge: string;
      rp: { name: string; id: string };
      user: { id: string; name: string; displayName: string };
      pubKeyCredParams: { type: string; alg: number }[];
      authenticatorSelection: Record<string, string>;
      timeout: number;
      excludeCredentials: { type: string; id: string }[];
    }>('/api/webauthn/register/options', { method: 'POST', body: {} }),
  webauthnRegisterVerify: (body: {
    credentialId: string;
    clientDataJSON: string;
    authenticatorData: string;
    publicKeySpki: string;
    transports: string[];
    label: string;
  }) => call<{ credential: WebAuthnCredentialInfo }>('/api/webauthn/register/verify', { method: 'POST', body }),
  webauthnLoginOptions: (username: string) =>
    call<{
      challenge: string;
      rpId: string;
      timeout: number;
      userVerification: string;
      allowCredentials: { type: string; id: string; transports?: string[] }[];
    }>('/api/webauthn/login/options', { method: 'POST', body: { username } }),
  webauthnLoginVerify: (body: {
    credentialId: string;
    clientDataJSON: string;
    authenticatorData: string;
    signature: string;
  }) => call<{ user: SessionUser }>('/api/webauthn/login/verify', { method: 'POST', body }),
  createTimeLock: (chatId: string, envelope: Envelope, unlockAt: string, expiresAt?: string | null) =>
    call<{ timeLock: TimeLockRecord }>(`/api/chats/${encodeURIComponent(chatId)}/timelock`, {
      method: 'POST',
      body: { envelope, unlockAt, expiresAt: expiresAt ?? null },
    }),
  listTimeLocks: (chatId?: string) =>
    call<{ timeLocks: TimeLockRecord[] }>(chatId ? `/api/timelocks?chatId=${encodeURIComponent(chatId)}` : '/api/timelocks'),
  openTimeLock: (messageId: string) =>
    call<{ envelope: Envelope; timeLock: TimeLockRecord }>(`/api/timelocks/${encodeURIComponent(messageId)}/open`, {
      method: 'POST',
      body: {},
    }),
  login: (username: string, password: string) =>
    call<{ user: SessionUser }>('/api/login', { method: 'POST', body: { username, password } }),
  logout: () => call<{ ok: boolean }>('/api/logout', { method: 'POST', body: {} }),
  me: () => call<{ user: SessionUser }>('/api/me'),
  setStealthMode: (stealthMode: boolean) =>
    call<{ stealthMode: boolean }>('/api/me/presence', { method: 'PATCH', body: { stealthMode } }),
  changeUsername: (username: string) =>
    call<{ user: SessionUser }>('/api/me/username', { method: 'PATCH', body: { username } }),
  changePassword: (currentPassword: string, newPassword: string) =>
    call<{ ok: boolean }>('/api/me/password', { method: 'POST', body: { currentPassword, newPassword } }),
  deleteAccount: (password: string) => call<{ ok: boolean }>('/api/me', { method: 'DELETE', body: { password } }),
  replaceKeys: (keyBundle: PublicKeyBundle) => call<{ ok: boolean }>('/api/keys', { method: 'POST', body: { keyBundle } }),

  createInvite: () => call<{ token: string; expiresAt: string }>('/api/invites', { method: 'POST', body: {} }),
  invitePreview: (token: string) => call<InvitePreview>(`/api/invites/${encodeURIComponent(token)}`),
  acceptInvite: (token: string) =>
    call<{ chatId: string; peer: User & { keyBundle: PublicKeyBundle } }>(`/api/invites/${encodeURIComponent(token)}/accept`, {
      method: 'POST',
      body: {},
    }),

  chats: () => call<{ chats: ChatSummary[] }>('/api/chats'),
  startChat: (username: string) => call<{ chat: ChatSummary }>('/api/chats', { method: 'POST', body: { username } }),
  peerKeyBundle: (chatId: string) =>
    call<{ keyBundle: PublicKeyBundle; updatedAt: string }>(`/api/chats/${encodeURIComponent(chatId)}/keybundle`),
  readReceipts: (chatId: string) =>
    call<{ receipts: { messageId: string; readAt: string }[] }>(`/api/chats/${encodeURIComponent(chatId)}/read-receipts`),

  sendMessage: (chatId: string, envelope: Envelope) =>
    call<SendMessageResult>(`/api/chats/${encodeURIComponent(chatId)}/messages`, { method: 'POST', body: { envelope } }),
  pending: () => call<{ messages: PendingMessage[] }>('/api/messages/pending'),
  ack: (messageId: string) => call<{ state: string; kind: string }>('/api/messages/ack', { method: 'POST', body: { messageId } }),
  relayStatus: (messageId: string) => call<RelayStatus>(`/api/messages/${encodeURIComponent(messageId)}/relay-status`),

  /* encrypted media blobs */
  uploadMedia: async (
    scope: { chatId?: string; groupId?: string },
    ciphertext: Uint8Array,
    viewOnce = false,
  ): Promise<ApiResult<{ mediaId: string; size: number }>> => {
    try {
      const headers: Record<string, string> = { 'content-type': 'application/octet-stream' };
      if (scope.chatId) headers['x-chat-id'] = scope.chatId;
      if (scope.groupId) headers['x-group-id'] = scope.groupId;
      if (viewOnce) headers['x-view-once'] = '1';
      const res = await fetch('/api/media', {
        method: 'POST',
        headers,
        body: ciphertext as BodyInit,
      });
      const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) {
        return { ok: false, status: res.status, error: typeof json['error'] === 'string' ? json['error'] : `http_${res.status}` };
      }
      return { ok: true, data: json as { mediaId: string; size: number } };
    } catch {
      return { ok: false, status: 0, error: 'network_error' };
    }
  },
  mediaViewStatus: (mediaId: string) => call<{ opened: boolean }>(`/api/media/${encodeURIComponent(mediaId)}/view`),
  mediaListenStatus: (mediaId: string) => call<{ listened: boolean }>(`/api/media/${encodeURIComponent(mediaId)}/listen`),
  recordMediaListen: (mediaId: string) => call<{ listened: boolean }>(
    `/api/media/${encodeURIComponent(mediaId)}/listen`, { method: 'POST', body: {}, keepalive: true },
  ),
  downloadMedia: async (mediaId: string, viewOnce = false): Promise<ApiResult<Uint8Array>> => {
    try {
      const path = `/api/media/${encodeURIComponent(mediaId)}`;
      const res = await (viewOnce ? fetch(`${path}/view`, { method: 'POST', cache: 'no-store' }) : fetch(path));
      if (!res.ok) return { ok: false, status: res.status, error: `http_${res.status}` };
      const buf = await res.arrayBuffer();
      return { ok: true, data: new Uint8Array(buf) };
    } catch {
      return { ok: false, status: 0, error: 'network_error' };
    }
  },

  /* E2EE groups */
  groups: () => call<{ groups: GroupSummary[] }>('/api/groups'),
  createGroup: (name: string, memberUsernames: string[]) =>
    call<{ group: GroupSummary }>('/api/groups', { method: 'POST', body: { name, memberUsernames } }),
  addGroupMember: (groupId: string, username: string) =>
    call<{ group: GroupSummary }>(`/api/groups/${encodeURIComponent(groupId)}/members`, {
      method: 'POST',
      body: { username },
    }),
  leaveGroup: (groupId: string) =>
    call<{ ok: boolean }>(`/api/groups/${encodeURIComponent(groupId)}/members/me`, { method: 'DELETE' }),
  getGroupKeys: (groupId: string) =>
    call<{ keys: WrappedSenderKey[] }>(`/api/groups/${encodeURIComponent(groupId)}/keys`),
  uploadGroupKeys: (
    groupId: string,
    keys: { recipientId: string; keyVersion: number; ivB64: string; ctB64: string }[],
  ) =>
    call<{ ok: boolean }>(`/api/groups/${encodeURIComponent(groupId)}/keys`, {
      method: 'POST',
      body: { keys },
    }),
  sendGroupMessage: (groupId: string, envelope: Envelope, keyVersion: number) =>
    call<{ messageId: string; acceptedAt: string; expiresAt: string }>(
      `/api/groups/${encodeURIComponent(groupId)}/messages`,
      { method: 'POST', body: { envelope, keyVersion } },
    ),
  pendingGroupMessages: () => call<{ messages: PendingGroupMessage[] }>('/api/groups/messages/pending'),
  ackGroupMessage: (messageId: string) =>
    call<{ ok: boolean }>('/api/groups/messages/ack', { method: 'POST', body: { messageId } }),

  /* Voice & video calls */
  rtcConfig: () => call<RtcConfigResponse>('/api/rtc-config'),
  listCalls: () => call<{ calls: CallHistoryRecord[] }>('/api/calls'),
  listChatCalls: (chatId: string) => call<{ calls: CallHistoryRecord[] }>(`/api/chats/${encodeURIComponent(chatId)}/calls`),

  /* LAN network discovery */
  networkInfo: () => call<NetworkInfo>('/api/network-info'),
};
