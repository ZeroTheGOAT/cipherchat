import { useEffect, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Text } from '@astryxdesign/core/Text';
import { decodeMessagePayload } from '@relayview/shared/payload';
import type { TimeLockRecord } from '@relayview/shared/types';
import { controller } from '../state/app.tsx';
import { ClockIcon, LockIcon, UnlockIcon } from './Icons.tsx';

function formatCountdown(ms: number): string {
  if (ms <= 0) return 'now';
  const totalSec = Math.ceil(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}h ${m}m ${s}s`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

function fmtTime(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

export function TimeLockCard({
  record,
  isOutgoing,
}: {
  record: TimeLockRecord;
  isOutgoing: boolean;
}) {
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const unlockMs = new Date(record.unlockAt).getTime();
  const expiresMs = record.expiresAt ? new Date(record.expiresAt).getTime() : null;
  const isLocked = now < unlockMs && !record.openedAt && !record.expiredAt;
  const isExpired =
    record.state === 'expired' ||
    !!record.expiredAt ||
    (!record.openedAt && expiresMs !== null && now >= expiresMs);

  useEffect(() => {
    if (!isLocked && (!expiresMs || record.openedAt || isExpired)) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [isLocked, expiresMs, record.openedAt, isExpired]);

  const rawCached = controller.getCachedPlaintext(record.messageId);
  const decoded = rawCached ? decodeMessagePayload(rawCached) : null;
  const textContent = decoded?.kind === 'text' ? decoded.text : rawCached;

  async function handleOpen() {
    setBusy(true);
    setError(null);
    const res = await controller.openTimeLocked(record.chatId, record.messageId);
    setBusy(false);
    if (!res.ok) {
      setError(
        res.error === 'still_locked'
          ? 'This message is still time-locked.'
          : res.error === 'expired'
            ? 'This message expired before it was opened.'
            : 'Could not open message.',
      );
    }
  }

  return (
    <div
      data-message-id={record.messageId}
      data-timelock="true"
      style={{
        display: 'flex',
        justifyContent: isOutgoing ? 'flex-end' : 'flex-start',
        width: '100%',
        padding: '4px 0',
      }}
    >
      <VStack
        gap={2}
        padding={3}
        hAlign="start"
        style={{
          maxWidth: '340px',
          width: '100%',
          border: '1px solid var(--color-border)',
          borderRadius: '12px',
          backgroundColor: 'var(--color-background-surface)',
        }}
      >
        <HStack gap={2} align="center" justify="between" width="100%">
          <HStack gap={1} align="center">
            {record.openedAt ? (
              <UnlockIcon width={14} height={14} />
            ) : isLocked ? (
              <LockIcon width={14} height={14} />
            ) : (
              <ClockIcon width={14} height={14} />
            )}
            <Text size="sm" style={{ fontWeight: 600 }}>
              Time-Locked Message
            </Text>
          </HStack>
          <Text type="supporting" size="sm">
            {fmtTime(record.unlockAt)}
          </Text>
        </HStack>

        {/* Content / Lock state */}
        {isOutgoing ? (
          <>
            {textContent && (
              <Text style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                {textContent}
              </Text>
            )}
            <Text type="supporting" size="sm">
              {record.openedAt
                ? `Your message was opened at ${fmtTime(record.openedAt)}.`
                : isExpired
                  ? 'Message not opened before expiry.'
                  : isLocked
                    ? `Locked until ${fmtTime(record.unlockAt)} (${formatCountdown(unlockMs - now)})`
                    : `Unlocked at ${fmtTime(record.unlockAt)} · Awaiting open`}
            </Text>
          </>
        ) : record.openedAt ? (
          <>
            <Text style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
              {textContent ?? 'Decrypted message'}
            </Text>
            <Text type="supporting" size="sm">
              Opened at {fmtTime(record.openedAt)} · Sender notified
            </Text>
          </>
        ) : isExpired ? (
          <Text type="supporting" size="sm">
            Message expired before it was opened.
          </Text>
        ) : isLocked ? (
          <VStack gap={1} hAlign="start">
            <Text type="supporting" size="sm">
              Cannot be opened until {fmtTime(record.unlockAt)}.
            </Text>
            <Text size="sm" style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}>
              Unlocks in {formatCountdown(unlockMs - now)}
            </Text>
          </VStack>
        ) : (
          <VStack gap={2} hAlign="start" width="100%">
            <Text type="supporting" size="sm">
              Ready to open. Opening will immediately notify the sender.
            </Text>
            <Button
              variant="primary"
              size="sm"
              label="Open message"
              isLoading={busy}
              onClick={() => void handleOpen()}
            />
          </VStack>
        )}

        {record.expiresAt && !record.openedAt && !isExpired && (
          <Text type="supporting" size="sm">
            Expires at {fmtTime(record.expiresAt)} if unopened
          </Text>
        )}

        {error && (
          <Text size="sm" style={{ color: 'var(--color-text-error)' }}>
            {error}
          </Text>
        )}
      </VStack>
    </div>
  );
}
