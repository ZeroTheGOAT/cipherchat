/**
 * API and realtime contract shared between client and server.
 * The relay never sees plaintext or key material — only envelopes,
 * account metadata, and timing.
 */

import type { Envelope } from './envelope.ts';
import type { PublicKeyBundle } from './crypto.ts';

export interface User {
  id: string;
  username: string;
  createdAt: string;
}

export interface SessionUser extends User {
  stealthMode: boolean;
  readReceiptsEnabled: boolean;
  autoBlurImages: boolean;
  recoveryKeysRemaining: number;
}

export type TimeLockState = 'locked' | 'unlocked' | 'opened' | 'expired';

export interface TimeLockRecord {
  messageId: string;
  chatId: string;
  senderId: string;
  recipientId: string;
  unlockAt: string;
  expiresAt: string | null;
  openedAt: string | null;
  expiredAt: string | null;
  createdAt: string;
  state: TimeLockState;
  /** Present only for sender or after recipient opens post-unlock */
  envelope?: Envelope;
}

export interface TimeLockEvent {
  messageId: string;
  chatId: string;
  event: 'created' | 'opened' | 'expired';
  unlockAt?: string;
  expiresAt?: string | null;
  openedAt?: string | null;
  expiredAt?: string | null;
  senderId?: string;
}

export interface BlockedUser {
  userId: string;
  username: string;
  blockedAt: string;
}

export interface DeviceSession {
  id: string;
  userAgent: string;
  deviceLabel: string;
  createdAt: string;
  lastActiveAt: string;
  expiresAt: string;
  current: boolean;
}

export interface WebAuthnCredentialInfo {
  id: string;
  credentialId: string;
  label: string;
  createdAt: string;
  lastUsedAt: string | null;
}

export type ChatThemeId = 'default' | 'grid' | 'dots' | 'paper' | 'slate' | 'sage';

export interface NotificationSettings {
  soundEnabled: boolean;
  desktopEnabled: boolean;
  showPreview: boolean;
  timeLockAlerts: boolean;
}

export interface ChatSummary {
  chatId: string;
  peer: User;
  peerKeyBundle: PublicKeyBundle;
  createdAt: string;
}

export interface GroupMember {
  user: User;
  keyBundle: PublicKeyBundle;
  role: 'admin' | 'member';
  joinedAt: string;
}

export interface GroupSummary {
  groupId: string;
  name: string;
  createdBy: string;
  createdAt: string;
  members: GroupMember[];
}

export interface WrappedSenderKey {
  groupId: string;
  senderId: string;
  recipientId: string;
  keyVersion: number;
  ivB64: string;
  ctB64: string;
  createdAt?: string;
}

export interface GroupEnvelope extends Envelope {
  keyVersion: number;
}

export interface PendingGroupMessage {
  envelope: GroupEnvelope;
  acceptedAt: string;
}

export interface InvitePreview {
  inviterUsername: string;
  expiresAt: string;
}

export type RelayState = 'queued' | 'delivered' | 'expired';

/**
 * The relay's claim about one message. `state` transitions:
 *   queued -> delivered  (recipient ack committed with queue deletion)
 *   queued -> expired    (deadline passed without committed ack)
 * A late ack can never move expired back to delivered.
 */
export interface RelayStatus {
  messageId: string;
  state: RelayState;
  /** ISO timestamp — queue deadline, present while queued */
  queueDeadline: string | null;
  /** ISO timestamp — when the queue copy was cleared (terminal states) */
  clearedAt: string | null;
  /** ISO timestamp — recipient confirmed local save (delivered only) */
  recipientSavedAt: string | null;
  /** ISO timestamp — when the relay answered this lookup */
  checkedAt: string;
}

/** POST /api/chats/:id/messages response */
export interface SendMessageResult {
  messageId: string;
  acceptedAt: string;
  expiresAt: string;
  /** true when this was a retry of an already-accepted message id */
  deduplicated: boolean;
  /** true when the recipient was live and the envelope was pushed immediately */
  pushedToRecipient: boolean;
}

/** GET /api/messages/pending item */
export interface PendingMessage {
  envelope: Envelope;
  acceptedAt: string;
}

/** Network info for LAN / offline-mode access */
export interface NetworkInfo {
  lanIps: string[];
  serverPort: number;
  isProduction: boolean;
}

export type CallKind = 'voice' | 'video';

export type CallHistoryStatus =
  | 'ringing'
  | 'answered'
  | 'missed'
  | 'declined'
  | 'cancelled'
  | 'no_answer'
  | 'failed';

export interface CallHistoryRecord {
  callId: string;
  chatId: string;
  callerId: string;
  calleeId: string;
  kind: CallKind;
  status: CallHistoryStatus;
  startedAt: string;
  connectedAt: string | null;
  endedAt: string | null;
  durationSeconds: number;
}

export interface RtcIceServer {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export interface RtcConfigResponse {
  iceServers: RtcIceServer[];
}

/** WebRTC signaling payloads (media itself is DTLS-SRTP encrypted peer-to-peer) */
export interface CallOfferPayload {
  callId: string;
  chatId: string;
  fromUserId: string;
  fromUsername: string;
  kind: CallKind;
  sdp: RTCSessionDescriptionInit;
  iceRestart?: boolean;
}

export interface CallAnswerPayload {
  callId: string;
  chatId: string;
  fromUserId: string;
  sdp: RTCSessionDescriptionInit;
}

export interface CallIcePayload {
  callId: string;
  chatId: string;
  fromUserId: string;
  candidate: RTCIceCandidateInit;
}

export interface CallControlPayload {
  callId: string;
  chatId: string;
  fromUserId: string;
  reason?: string;
}

/** socket.io server -> client events */
export interface ServerToClientEvents {
  'message:new': (payload: { envelope: Envelope; acceptedAt: string }) => void;
  'message:status': (payload: RelayStatus) => void;
  'media:viewed': (payload: { mediaId: string }) => void;
  'media:listened': (payload: { mediaId: string }) => void;
  'chat:read': (payload: { chatId: string; readerId: string; messageIds: string[]; readAt: string }) => void;
  'presence:snapshot': (payload: { onlineUserIds: string[]; lastSeen: Record<string, string> }) => void;
  'presence:update': (payload: { userId: string; online: boolean; lastSeenAt: string | null }) => void;
  'presence:setting': (payload: { stealthMode: boolean }) => void;
  'typing:update': (payload: { chatId: string; isGroup: boolean; userId: string; username: string; typing: boolean }) => void;
  'group:updated': (payload: { groupId: string }) => void;
  'group:key': (payload: WrappedSenderKey) => void;
  'group:message': (payload: { envelope: GroupEnvelope; acceptedAt: string }) => void;
  'call:offer': (payload: CallOfferPayload) => void;
  'call:ringing': (payload: CallControlPayload) => void;
  'call:answer': (payload: CallAnswerPayload) => void;
  'call:ice': (payload: CallIcePayload) => void;
  'call:reject': (payload: CallControlPayload) => void;
  'call:hangup': (payload: CallControlPayload) => void;
  'call:history': (payload: { record: CallHistoryRecord }) => void;
  'timelock:update': (payload: TimeLockEvent) => void;
}

/** socket.io client -> server events */
export interface ClientToServerEvents {
  'typing:start': (payload: { chatId: string; isGroup?: boolean }) => void;
  'typing:stop': (payload: { chatId: string; isGroup?: boolean }) => void;
  'chat:read': (payload: { chatId: string; messageIds: string[] }) => void;
  'call:offer': (payload: { callId: string; chatId: string; toUserId: string; kind: CallKind; sdp: RTCSessionDescriptionInit; iceRestart?: boolean }) => void;
  'call:ringing': (payload: { callId: string; chatId: string; toUserId: string }) => void;
  'call:answer': (payload: { callId: string; chatId: string; toUserId: string; sdp: RTCSessionDescriptionInit }) => void;
  'call:ice': (payload: { callId: string; chatId: string; toUserId: string; candidate: RTCIceCandidateInit }) => void;
  'call:reject': (payload: { callId: string; chatId: string; toUserId: string; reason?: string }) => void;
  'call:hangup': (payload: { callId: string; chatId: string; toUserId: string; reason?: string }) => void;
}

export const INVITE_TTL_HOURS = 48;
export const DEFAULT_QUEUE_TTL_HOURS = 24 * 7; // 7 days
export const STATUS_RECORD_TTL_HOURS = 24 * 7; // 7 days after terminal state
export const MAX_MEDIA_BYTES = 25 * 1024 * 1024; // 25 MiB encrypted blob cap

export type { Envelope, PublicKeyBundle };
