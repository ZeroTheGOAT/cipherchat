/**
 * Socket.IO realtime layer. Sockets authenticate with the same session
 * cookie as the REST API at handshake time, join a per-user room, and
 * are origin-checked against an allowlist (OWASP WebSocket guidance).
 * Events are emitted only after database transactions commit.
 *
 * Also handles ephemeral realtime signals: online presence, typing
 * indicators, read receipts, and WebRTC voice/video call signaling.
 */

import { Server as SocketServer } from 'socket.io';
import type { Server as HttpServer } from 'node:http';
import type pg from 'pg';
import type { ClientToServerEvents, ServerToClientEvents } from '@relayview/shared/types';
import { isUuid } from '@relayview/shared/util';
import { parseCookies } from './security.ts';
import { lookupSession } from './auth.ts';
import { getChatIfParticipant } from './routes-chats.ts';
import { getGroupMemberIds, isGroupMember } from './routes-groups.ts';
import type { ServerConfig } from './config.ts';

export type Io = SocketServer<ClientToServerEvents, ServerToClientEvents>;

const userRoom = (userId: string) => `user:${userId}`;

/** Collect all peer user IDs that share a 1:1 chat or group with userId. */
async function getRelatedPeerIds(pool: pg.Pool, userId: string): Promise<string[]> {
  const { rows } = await pool.query<{ peer_id: string }>(
    `SELECT CASE WHEN user_a = $1 THEN user_b ELSE user_a END AS peer_id
       FROM chats WHERE user_a = $1 OR user_b = $1
     UNION
     SELECT gm2.user_id AS peer_id
       FROM group_members gm1
       JOIN group_members gm2 ON gm2.group_id = gm1.group_id
      WHERE gm1.user_id = $1 AND gm2.user_id <> $1`,
    [userId],
  );
  return rows.map((r) => r.peer_id);
}

export function setupRealtime(httpServer: HttpServer, pool: pg.Pool, config: ServerConfig): Io {
  const io: Io = new SocketServer(httpServer, {
    // same-origin deployment: no CORS needed; cross-origin dev goes through the Vite proxy
    cors: { origin: false },
    serveClient: false,
  });

  const lastSeenMap = new Map<string, string>();

  io.use(async (socket, next) => {
    try {
      const origin = socket.handshake.headers.origin;
      if (origin && config.allowedOrigins.length > 0 && !config.allowedOrigins.includes(origin)) {
        const host = socket.handshake.headers.host;
        let originHost = '';
        try {
          originHost = new URL(origin).host;
        } catch {
          // malformed origin — reject below
        }
        if (originHost !== host) {
          next(new Error('origin not allowed'));
          return;
        }
      }

      const token = parseCookies(socket.handshake.headers.cookie)['rv_session'];
      if (!token) {
        next(new Error('unauthenticated'));
        return;
      }
      const user = await lookupSession(pool, token);
      if (!user) {
        next(new Error('unauthenticated'));
        return;
      }
      socket.data['userId'] = user.id;
      socket.data['username'] = user.username;
      next();
    } catch {
      next(new Error('unauthenticated'));
    }
  });

  io.on('connection', (socket) => {
    const userId = socket.data['userId'] as string;
    const username = socket.data['username'] as string;
    const wasOnline = isUserOnline(io, userId);

    void socket.join(userRoom(userId));

    // Presence snapshot + broadcast online transition to peers
    void getRelatedPeerIds(pool, userId)
      .then((peers) => {
        const onlineUserIds = peers.filter((pid) => isUserOnline(io, pid));
        const lastSeen: Record<string, string> = {};
        for (const pid of peers) {
          const ts = lastSeenMap.get(pid);
          if (ts) lastSeen[pid] = ts;
        }
        socket.emit('presence:snapshot', { onlineUserIds, lastSeen });
        if (!wasOnline) {
          for (const pid of peers) {
            emitToUser(io, pid, 'presence:update', { userId, online: true, lastSeenAt: null });
          }
        }
      })
      .catch(() => {});

    // Typing indicators (1:1 or group)
    const handleTyping = async (chatId: string, isGroup: boolean, typing: boolean) => {
      if (!isUuid(chatId)) return;
      if (isGroup) {
        if (!(await isGroupMember(pool, chatId, userId))) return;
        const members = await getGroupMemberIds(pool, chatId);
        for (const mid of members) {
          if (mid !== userId) {
            emitToUser(io, mid, 'typing:update', { chatId, isGroup: true, userId, username, typing });
          }
        }
      } else {
        const chat = await getChatIfParticipant(pool, chatId, userId);
        if (!chat) return;
        const peerId = chat.user_a === userId ? chat.user_b : chat.user_a;
        emitToUser(io, peerId, 'typing:update', { chatId, isGroup: false, userId, username, typing });
      }
    };

    socket.on('typing:start', ({ chatId, isGroup }) => {
      void handleTyping(chatId, !!isGroup, true).catch(() => {});
    });
    socket.on('typing:stop', ({ chatId, isGroup }) => {
      void handleTyping(chatId, !!isGroup, false).catch(() => {});
    });

    // Read receipts (1:1)
    socket.on('chat:read', ({ chatId, messageIds }) => {
      if (!isUuid(chatId) || !Array.isArray(messageIds) || messageIds.length === 0) return;
      const cleanIds = messageIds.filter((id) => isUuid(id)).slice(0, 100);
      if (cleanIds.length === 0) return;
      void getChatIfParticipant(pool, chatId, userId)
        .then((chat) => {
          if (!chat) return;
          const peerId = chat.user_a === userId ? chat.user_b : chat.user_a;
          emitToUser(io, peerId, 'chat:read', {
            chatId,
            readerId: userId,
            messageIds: cleanIds,
            readAt: new Date().toISOString(),
          });
        })
        .catch(() => {});
    });

    // WebRTC call signaling (1:1 verified participants only)
    const canSignalPeer = async (chatId: string, toUserId: string): Promise<boolean> => {
      if (!isUuid(chatId) || !isUuid(toUserId) || toUserId === userId) return false;
      const chat = await getChatIfParticipant(pool, chatId, userId);
      if (!chat) return false;
      return chat.user_a === toUserId || chat.user_b === toUserId;
    };

    socket.on('call:offer', (payload) => {
      void canSignalPeer(payload.chatId, payload.toUserId)
        .then((ok) => {
          if (!ok) return;
          emitToUser(io, payload.toUserId, 'call:offer', {
            callId: payload.callId,
            chatId: payload.chatId,
            fromUserId: userId,
            fromUsername: username,
            kind: payload.kind,
            sdp: payload.sdp,
          });
        })
        .catch(() => {});
    });

    socket.on('call:answer', (payload) => {
      void canSignalPeer(payload.chatId, payload.toUserId)
        .then((ok) => {
          if (!ok) return;
          emitToUser(io, payload.toUserId, 'call:answer', {
            callId: payload.callId,
            chatId: payload.chatId,
            fromUserId: userId,
            sdp: payload.sdp,
          });
        })
        .catch(() => {});
    });

    socket.on('call:ice', (payload) => {
      void canSignalPeer(payload.chatId, payload.toUserId)
        .then((ok) => {
          if (!ok) return;
          emitToUser(io, payload.toUserId, 'call:ice', {
            callId: payload.callId,
            chatId: payload.chatId,
            fromUserId: userId,
            candidate: payload.candidate,
          });
        })
        .catch(() => {});
    });

    socket.on('call:reject', (payload) => {
      void canSignalPeer(payload.chatId, payload.toUserId)
        .then((ok) => {
          if (!ok) return;
          emitToUser(io, payload.toUserId, 'call:reject', {
            callId: payload.callId,
            chatId: payload.chatId,
            fromUserId: userId,
            reason: payload.reason,
          });
        })
        .catch(() => {});
    });

    socket.on('call:hangup', (payload) => {
      void canSignalPeer(payload.chatId, payload.toUserId)
        .then((ok) => {
          if (!ok) return;
          emitToUser(io, payload.toUserId, 'call:hangup', {
            callId: payload.callId,
            chatId: payload.chatId,
            fromUserId: userId,
            reason: payload.reason,
          });
        })
        .catch(() => {});
    });

    socket.on('disconnect', () => {
      if (!isUserOnline(io, userId)) {
        const nowIso = new Date().toISOString();
        lastSeenMap.set(userId, nowIso);
        void getRelatedPeerIds(pool, userId)
          .then((peers) => {
            for (const pid of peers) {
              emitToUser(io, pid, 'presence:update', { userId, online: false, lastSeenAt: nowIso });
            }
          })
          .catch(() => {});
      }
    });
  });

  return io;
}

export function emitToUser<K extends keyof ServerToClientEvents>(
  io: Io,
  userId: string,
  event: K,
  payload: Parameters<ServerToClientEvents[K]>[0],
): void {
  (io.to(userRoom(userId)) as { emit: (e: string, p: unknown) => void }).emit(event, payload);
}

/** Is the user currently connected with at least one live socket? */
export function isUserOnline(io: Io, userId: string): boolean {
  const room = io.sockets.adapter.rooms.get(userRoom(userId));
  return (room?.size ?? 0) > 0;
}
