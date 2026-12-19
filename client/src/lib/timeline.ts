import type { TimeLockRecord } from '@relayview/shared/types';
import type { DisplayMessage } from './controller.ts';

/**
 * One entry in a chat's transcript. Regular messages and time-locked messages
 * live in separate stores, but they share a single chronological timeline.
 */
export type TimelineEntry =
  | { kind: 'message'; id: string; at: number; message: DisplayMessage }
  | { kind: 'timelock'; id: string; at: number; record: TimeLockRecord };

function timeOf(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  return Number.isNaN(t) ? null : t;
}

/**
 * Merge regular messages and time-locked messages into one timeline ordered by
 * when each item was sent (ascending). Regular messages keep their existing
 * order (clientSentAt, the sender's clock at send time). Time-locked messages are positioned by
 * their creation time, never by their unlock time, so newer messages sent
 * afterwards appear below them. Ties are broken deterministically by id.
 */
export function buildTimeline(messages: DisplayMessage[], timeLocks: TimeLockRecord[]): TimelineEntry[] {
  const entries: TimelineEntry[] = [];
  const seen = new Set<string>();

  for (const message of messages) {
    if (seen.has(message.messageId)) continue;
    seen.add(message.messageId);
    entries.push({
      kind: 'message',
      id: message.messageId,
      at: message.clientSentAt,
      message,
    });
  }

  for (const record of timeLocks) {
    // A time-locked message is rendered by its own card only; never twice.
    if (seen.has(record.messageId)) continue;
    seen.add(record.messageId);
    entries.push({
      kind: 'timelock',
      id: record.messageId,
      at: timeOf(record.createdAt) ?? timeOf(record.unlockAt) ?? 0,
      record,
    });
  }

  return entries.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
