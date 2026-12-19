/**
 * Voice & video call configuration and persistent call history endpoints.
 */

import { Router } from 'express';
import type pg from 'pg';
import type { CallHistoryRecord, CallHistoryStatus, CallKind } from '@relayview/shared/types';
import { isUuid } from '@relayview/shared/util';
import { requireAuth, type AuthedRequest } from './auth.ts';
import type { ServerConfig } from './config.ts';
import { getChatIfParticipant } from './routes-chats.ts';

interface CallHistoryRow {
  call_id: string;
  chat_id: string;
  caller_id: string;
  callee_id: string;
  kind: CallKind;
  status: CallHistoryStatus;
  started_at: Date;
  connected_at: Date | null;
  ended_at: Date | null;
  duration_seconds: number;
}

export function rowToCallHistory(row: CallHistoryRow): CallHistoryRecord {
  return {
    callId: row.call_id,
    chatId: row.chat_id,
    callerId: row.caller_id,
    calleeId: row.callee_id,
    kind: row.kind,
    status: row.status,
    startedAt: row.started_at.toISOString(),
    connectedAt: row.connected_at ? row.connected_at.toISOString() : null,
    endedAt: row.ended_at ? row.ended_at.toISOString() : null,
    durationSeconds: row.duration_seconds,
  };
}

export async function recordCallStart(
  pool: pg.Pool,
  input: { callId: string; chatId: string; callerId: string; calleeId: string; kind: CallKind },
): Promise<CallHistoryRecord | null> {
  const { rows } = await pool.query<CallHistoryRow>(
    `INSERT INTO call_history (call_id, chat_id, caller_id, callee_id, kind, status)
     VALUES ($1, $2, $3, $4, $5, 'ringing')
     ON CONFLICT (call_id) DO NOTHING
     RETURNING call_id, chat_id, caller_id, callee_id, kind, status, started_at, connected_at, ended_at, duration_seconds`,
    [input.callId, input.chatId, input.callerId, input.calleeId, input.kind],
  );
  return rows[0] ? rowToCallHistory(rows[0]) : null;
}

export async function markCallAnswered(pool: pg.Pool, callId: string): Promise<CallHistoryRecord | null> {
  const { rows } = await pool.query<CallHistoryRow>(
    `UPDATE call_history
        SET status = 'answered',
            connected_at = COALESCE(connected_at, now())
      WHERE call_id = $1 AND ended_at IS NULL
     RETURNING call_id, chat_id, caller_id, callee_id, kind, status, started_at, connected_at, ended_at, duration_seconds`,
    [callId],
  );
  return rows[0] ? rowToCallHistory(rows[0]) : null;
}

export async function finalizeCallRecord(
  pool: pg.Pool,
  callId: string,
  terminalStatus: Exclude<CallHistoryStatus, 'ringing'>,
): Promise<CallHistoryRecord | null> {
  const { rows } = await pool.query<CallHistoryRow>(
    `UPDATE call_history
        SET status = CASE
              WHEN connected_at IS NOT NULL THEN 'answered'
              ELSE $2
            END,
            ended_at = now(),
            duration_seconds = CASE
              WHEN connected_at IS NOT NULL THEN GREATEST(1, FLOOR(EXTRACT(EPOCH FROM (now() - connected_at)))::int)
              ELSE 0
            END
      WHERE call_id = $1 AND ended_at IS NULL
     RETURNING call_id, chat_id, caller_id, callee_id, kind, status, started_at, connected_at, ended_at, duration_seconds`,
    [callId, terminalStatus],
  );
  return rows[0] ? rowToCallHistory(rows[0]) : null;
}

export function callRoutes(pool: pg.Pool, config: ServerConfig): Router {
  const router = Router();

  router.get('/api/rtc-config', requireAuth, (_req, res) => {
    res.json({ iceServers: config.iceServers });
  });

  router.get('/api/calls', requireAuth, async (req, res, next) => {
    try {
      const userId = (req as AuthedRequest).user!.id;
      const { rows } = await pool.query<CallHistoryRow>(
        `SELECT call_id, chat_id, caller_id, callee_id, kind, status, started_at, connected_at, ended_at, duration_seconds
           FROM call_history
          WHERE (caller_id = $1 OR callee_id = $1)
            AND ended_at IS NOT NULL
          ORDER BY started_at ASC
          LIMIT 500`,
        [userId],
      );
      res.json({ calls: rows.map(rowToCallHistory) });
    } catch (err) {
      next(err);
    }
  });

  router.get('/api/chats/:chatId/calls', requireAuth, async (req, res, next) => {
    try {
      const chatId = req.params['chatId'];
      if (!isUuid(chatId)) {
        res.status(400).json({ error: 'invalid_chat_id' });
        return;
      }
      const chat = await getChatIfParticipant(pool, chatId, (req as AuthedRequest).user!.id);
      if (!chat) {
        res.status(404).json({ error: 'chat_not_found' });
        return;
      }
      const { rows } = await pool.query<CallHistoryRow>(
        `SELECT call_id, chat_id, caller_id, callee_id, kind, status, started_at, connected_at, ended_at, duration_seconds
           FROM call_history
          WHERE chat_id = $1
            AND ended_at IS NOT NULL
          ORDER BY started_at ASC
          LIMIT 200`,
        [chatId],
      );
      res.json({ calls: rows.map(rowToCallHistory) });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
