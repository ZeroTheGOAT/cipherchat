import { useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { decryptContextLockedPayload } from '@relayview/shared/crypto';
import { formatFileSize, type ContextLockedPayload, type MediaPayload } from '@relayview/shared/payload';
import { MediaAttachment } from './MediaAttachment.tsx';
import { LockIcon, UnlockIcon } from './Icons.tsx';

type UnlockedInner =
  | { kind: 'text'; text: string }
  | {
      kind: 'media';
      mediaId: string;
      fileName: string;
      mimeType: string;
      size: number;
      keyB64: string;
      ivB64: string;
      sha256B64: string;
      caption?: string;
    };

export function ContextLockedCard({
  payload,
  isOutgoing,
  senderName,
}: {
  payload: ContextLockedPayload;
  isOutgoing: boolean;
  senderName: string;
}) {
  const [answer, setAnswer] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unlocked, setUnlocked] = useState<UnlockedInner | null>(null);

  async function handleUnlock() {
    if (!answer.trim()) return;
    setBusy(true);
    setError(null);
    const plain = await decryptContextLockedPayload(
      {
        saltB64: payload.saltB64,
        ivB64: payload.ivB64,
        ctB64: payload.ctB64,
        iterations: payload.iterations,
      },
      answer,
    );
    setBusy(false);
    if (plain === null) {
      setError('Incorrect answer. Content remains locked.');
      return;
    }
    try {
      const parsed = JSON.parse(plain) as UnlockedInner;
      setUnlocked(parsed);
      setAnswer('');
    } catch {
      setUnlocked({ kind: 'text', text: plain });
      setAnswer('');
    }
  }

  if (unlocked) {
    return (
      <VStack
        gap={2}
        padding={2}
        width="100%"
        hAlign="start"
        style={{
          border: '1px solid var(--color-border)',
          borderRadius: '8px',
          minWidth: '220px',
        }}
      >
        <HStack justify="between" align="center" width="100%">
          <HStack gap={1} align="center">
            <UnlockIcon width={14} height={14} />
            <Text size="sm" style={{ fontWeight: 600 }}>
              Verified &amp; Unlocked
            </Text>
          </HStack>
          <Button
            variant="ghost"
            size="sm"
            label="Lock"
            onClick={() => setUnlocked(null)}
          />
        </HStack>

        {unlocked.kind === 'text' ? (
          <Text style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
            {unlocked.text}
          </Text>
        ) : (
          <MediaAttachment
            payload={{
              __cc: 1,
              kind: 'media',
              mediaId: unlocked.mediaId,
              fileName: unlocked.fileName,
              mimeType: unlocked.mimeType,
              size: unlocked.size,
              keyB64: unlocked.keyB64,
              ivB64: unlocked.ivB64,
              sha256B64: unlocked.sha256B64,
              caption: unlocked.caption,
            } satisfies MediaPayload}
            isOutgoing={isOutgoing}
            senderName={senderName}
          />
        )}
      </VStack>
    );
  }

  return (
    <VStack
      gap={2}
      padding={2}
      width="100%"
      hAlign="start"
      style={{
        border: '1px solid var(--color-border)',
        borderRadius: '8px',
        backgroundColor: 'var(--color-background-surface)',
        minWidth: '230px',
      }}
    >
      <HStack gap={2} align="center">
        <LockIcon width={15} height={15} />
        <Text size="sm" style={{ fontWeight: 600 }}>
          {payload.lockedKind === 'media'
            ? `Locked Document${payload.fileName ? `: ${payload.fileName}` : ''}`
            : 'Context-Verified Encrypted Message'}
        </Text>
      </HStack>

      {payload.lockedKind === 'media' && typeof payload.size === 'number' && (
        <Text type="supporting" size="sm">
          {formatFileSize(payload.size)} · Encrypted locally
        </Text>
      )}

      <Text size="sm" style={{ fontWeight: 500 }}>
        Question: {payload.question}
      </Text>

      <HStack gap={2} align="end" width="100%">
        <div style={{ flex: 1 }}>
          <TextInput
            label="Answer"
            isLabelHidden
            placeholder="Enter answer to unlock…"
            value={answer}
            onChange={setAnswer}
          />
        </div>
        <Button
          variant="primary"
          size="sm"
          label="Unlock"
          isLoading={busy}
          isDisabled={!answer.trim() || busy}
          onClick={() => void handleUnlock()}
        />
      </HStack>

      {error && (
        <Text size="sm" style={{ color: 'var(--color-text-error)' }}>
          {error}
        </Text>
      )}
    </VStack>
  );
}
