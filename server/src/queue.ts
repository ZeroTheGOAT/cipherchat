/**
 * The relay queue: ciphertext retention, acknowledgement and expiry.
 *
 * Invariants enforced here (per spec):
 *  - The recipient acknowledges only after validation, decryption and
 *    local persistence (client-side duty); the server then records the
 *    terminal state AND removes the queued ciphertext in ONE transaction.
 *  - Acknowledgement vs expiry is resolved atomically under a row lock:
 *    a late acknowledgement can never change an expired outcome.
 *  - The expiry deadline is applied using the relay's clock on delivery,
 *    acknowledgement and status lookup, plus a periodic sweep.
 *  - Terminal status records (no ciphertext) are kept for a bounded
 *    retention window, separate from the active queue.
 */

import type pg from 'pg';
import type { Envelope, RelayStatus } from '@relayview/shared/types';
import { inTransaction } from './db.ts';

export interface QueueRow {
  message_id: string;
  chat_id: string;
  sender_id: string;
  recipient_id: string;
  envelope: Envelope;
  accepted_at: Date;
  expires_at: Date;
}

export type AckOutcome =
  | { kind: 'delivered'; status: TerminalStatus }
  | { kind: 'expired_late_ack'; status: TerminalStatus }
  | { kind: 'already_terminal'; status: TerminalStatus }
  | { kind: 'not_recipient' }
  | { kind: 'not_found' };

export interface TerminalStatus {
  messageId: string;
  chatId: string;
  senderId: string;
  recipientId: string;
  state: 'delivered' | 'expired';
  acceptedAt: Date;
  clearedAt: Date;
  recipientSavedAt: Date | null;
}

interface StatusRow {
  message_id: string;
  chat_id: string;
  sender_id: string;
  recipient_id: string;
  state: 'delivered' | 'expired';
  accepted_at: Date;
  cleared_at: Date;
  recipient_saved_at: Date | null;
}

function toTerminalStatus(r: StatusRow): TerminalStatus {
  return {
    messageId: r.message_id,
    chatId: r.chat_id,
    senderId: r.sender_id,
    recipientId: r.recipient_id,
    state: r.state,
    acceptedAt: r.accepted_at,
    clearedAt: r.cleared_at,
    recipientSavedAt: r.recipient_saved_at,
  };
}

/**
 * Insert ciphertext into the queue. Idempotent on the client-generated
 * message id: a retry of the SAME envelope returns the existing row,
 * a conflicting envelope under the same id is rejected.
 */
export async function enqueueMessage(
  pool: pg.Pool,
  params: {
    messageId: string;
    chatId: string;
    senderId: string;
    recipientId: string;
    envelope: Envelope;
    ttlHours: number;
  },
): Promise<{ row: QueueRow; deduplicated: boolean }> {
  const client = await pool.connect();
  try {
    const existing = await client.query<QueueRow>(
      'SELECT * FROM queue_messages WHERE message_id = $1',
      [params.messageId],
    );
    if (existing.rows[0]) {
      const row = existing.rows[0];
      // field-wise comparison: JSONB key ordering is not preserved, so a
      // serialized-JSON comparison would false-negative on exact retries
      const a = row.envelope;
      const b = params.envelope;
      const sameEnvelope =
        a.v === b.v &&
        a.chatId === b.chatId &&
        a.senderId === b.senderId &&
        a.messageId === b.messageId &&
        a.iv === b.iv &&
        a.clientSentAt === b.clientSentAt &&
        a.ct === b.ct;
      const same = row.chat_id === params.chatId && row.sender_id === params.senderId && sameEnvelope;
      if (!same) throw Object.assign(new Error('message id conflict'), { code: 'ID_CONFLICT' });
      return { row, deduplicated: true };
    }
    const inserted = await client.query<QueueRow>(
      `INSERT INTO queue_messages (message_id, chat_id, sender_id, recipient_id, envelope, expires_at)
       VALUES ($1, $2, $3, $4, $5, now() + make_interval(hours => $6))
       RETURNING *`,
      [
        params.messageId,
        params.chatId,
        params.senderId,
        params.recipientId,
        JSON.stringify(params.envelope),
        params.ttlHours,
      ],
    );
    return { row: inserted.rows[0]!, deduplicated: false };
  } finally {
    client.release();
  }
}

/** Shared transition: inside a transaction, move a queue row to its terminal state. */
async function resolveTerminal(
  client: pg.PoolClient,
  row: QueueRow,
  state: 'delivered' | 'expired',
  statusTtlHours: number,
): Promise<TerminalStatus> {
  const inserted = await client.query<StatusRow>(
    `INSERT INTO message_status
       (message_id, chat_id, sender_id, recipient_id, state, accepted_at, cleared_at, recipient_saved_at, purge_after)
     VALUES ($1, $2, $3, $4, $5, $6, now(), CASE WHEN $5 = 'delivered' THEN now() ELSE NULL END, now() + make_interval(hours => $7))
     ON CONFLICT (message_id) DO NOTHING
     RETURNING *`,
    [row.message_id, row.chat_id, row.sender_id, row.recipient_id, state, row.accepted_at, statusTtlHours],
  );
  await client.query('DELETE FROM queue_messages WHERE message_id = $1', [row.message_id]);
  if (inserted.rows[0]) return toTerminalStatus(inserted.rows[0]);
  // Lost a race with a concurrent resolver; read what won.
  const winner = await client.query<StatusRow>('SELECT * FROM message_status WHERE message_id = $1', [
    row.message_id,
  ]);
  return toTerminalStatus(winner.rows[0]!);
}

/**
 * Recipient acknowledgement. One transaction decides the outcome:
 * delivered if the deadline has not passed, expired otherwise — and a
 * late ack can never flip an expired outcome back.
 */
export async function acknowledgeMessage(
  pool: pg.Pool,
  messageId: string,
  requesterId: string,
  statusTtlHours: number,
): Promise<AckOutcome> {
  return inTransaction(pool, async (client) => {
    const found = await client.query<QueueRow>(
      'SELECT * FROM queue_messages WHERE message_id = $1 FOR UPDATE',
      [messageId],
    );
    const row = found.rows[0];
    if (!row) {
      const terminal = await client.query<StatusRow>(
        'SELECT * FROM message_status WHERE message_id = $1',
        [messageId],
      );
      if (terminal.rows[0]) {
        return { kind: 'already_terminal', status: toTerminalStatus(terminal.rows[0]) } as AckOutcome;
      }
      return { kind: 'not_found' } as AckOutcome;
    }
    if (row.recipient_id !== requesterId) return { kind: 'not_recipient' } as AckOutcome;

    const expired = await client.query<{ expired: boolean }>(
      'SELECT now() >= $1::timestamptz AS expired',
      [row.expires_at],
    );
    if (expired.rows[0]!.expired) {
      const status = await resolveTerminal(client, row, 'expired', statusTtlHours);
      return { kind: 'expired_late_ack', status } as AckOutcome;
    }
    const status = await resolveTerminal(client, row, 'delivered', statusTtlHours);
    return { kind: 'delivered', status } as AckOutcome;
  });
}

/**
 * Expire one queued message if its deadline has passed. Returns the
 * terminal status when a transition happened, null otherwise.
 */
export async function expireIfDue(
  pool: pg.Pool,
  messageId: string,
  statusTtlHours: number,
): Promise<TerminalStatus | null> {
  return inTransaction(pool, async (client) => {
    const found = await client.query<QueueRow>(
      'SELECT * FROM queue_messages WHERE message_id = $1 FOR UPDATE',
      [messageId],
    );
    const row = found.rows[0];
    if (!row) return null;
    const due = await client.query<{ due: boolean }>('SELECT now() >= $1::timestamptz AS due', [
      row.expires_at,
    ]);
    if (!due.rows[0]!.due) return null;
    return resolveTerminal(client, row, 'expired', statusTtlHours);
  });
}

/** Periodic sweep: expire every due queue row and purge old status records. */
export async function sweepExpired(
  pool: pg.Pool,
  statusTtlHours: number,
  batchSize = 100,
): Promise<{ expired: TerminalStatus[] }> {
  const { rows } = await pool.query<{ message_id: string }>(
    'SELECT message_id FROM queue_messages WHERE expires_at <= now() ORDER BY expires_at LIMIT $1',
    [batchSize],
  );
  const expired: TerminalStatus[] = [];
  for (const r of rows) {
    const status = await expireIfDue(pool, r.message_id, statusTtlHours).catch(() => null);
    if (status) expired.push(status);
  }
  await pool.query('DELETE FROM message_status WHERE purge_after <= now()');
  return { expired };
}

/** Non-expired queued envelopes awaiting the recipient. */
export async function getPendingForRecipient(
  pool: pg.Pool,
  recipientId: string,
): Promise<{ envelope: Envelope; acceptedAt: Date; messageId: string; expiresAt: Date }[]> {
  const { rows } = await pool.query<QueueRow>(
    `SELECT * FROM queue_messages WHERE recipient_id = $1 AND expires_at > now() ORDER BY accepted_at`,
    [recipientId],
  );
  return rows.map((r) => ({
    envelope: r.envelope,
    acceptedAt: r.accepted_at,
    messageId: r.message_id,
    expiresAt: r.expires_at,
  }));
}

/**
 * Sender-scoped relay status lookup. Applies the expiry deadline lazily:
 * an overdue row that somehow still sits in the queue is resolved to
 * expired inside the lookup. Returns null when no record exists (or it
 * has been purged) — the client renders that as "Unavailable".
 */
export async function getRelayStatus(
  pool: pg.Pool,
  messageId: string,
  requesterId: string,
  statusTtlHours: number,
): Promise<RelayStatus | null> {
  const { rows } = await pool.query<QueueRow>('SELECT * FROM queue_messages WHERE message_id = $1', [
    messageId,
  ]);
  const row = rows[0];
  const now = new Date();

  if (row) {
    if (row.sender_id !== requesterId) return null;
    if (row.expires_at.getTime() <= now.getTime()) {
      const terminal = await expireIfDue(pool, messageId, statusTtlHours);
      if (terminal) {
        return {
          messageId,
          state: 'expired',
          queueDeadline: null,
          clearedAt: terminal.clearedAt.toISOString(),
          recipientSavedAt: null,
          checkedAt: now.toISOString(),
        };
      }
    }
    return {
      messageId,
      state: 'queued',
      queueDeadline: row.expires_at.toISOString(),
      clearedAt: null,
      recipientSavedAt: null,
      checkedAt: now.toISOString(),
    };
  }

  const status = await pool.query<StatusRow & { purge_after: Date }>(
    'SELECT * FROM message_status WHERE message_id = $1 AND purge_after > now()',
    [messageId],
  );
  const s = status.rows[0];
  if (!s || s.sender_id !== requesterId) return null;
  return {
    messageId,
    state: s.state,
    queueDeadline: null,
    clearedAt: s.cleared_at.toISOString(),
    recipientSavedAt: s.recipient_saved_at ? s.recipient_saved_at.toISOString() : null,
    checkedAt: now.toISOString(),
  };
}
