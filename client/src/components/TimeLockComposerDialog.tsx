import { useState, type FormEvent } from 'react';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Text } from '@astryxdesign/core/Text';
import { TextArea } from '@astryxdesign/core/TextArea';

function toLocalDateTimeInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function TimeLockComposerDialog({
  isOpen,
  onClose,
  onSend,
}: {
  isOpen: boolean;
  onClose: () => void;
  onSend: (text: string, unlockAtIso: string, expiresAtIso: string | null) => Promise<{ ok: boolean; error?: string }>;
}) {
  const [text, setText] = useState('');
  const [unlockLocal, setUnlockLocal] = useState(() => toLocalDateTimeInput(new Date(Date.now() + 2 * 60_000)));
  const [expiryLocal, setExpiryLocal] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!text.trim()) {
      setError('Enter a message.');
      return;
    }
    const unlockDate = new Date(unlockLocal);
    if (Number.isNaN(unlockDate.getTime())) {
      setError('Choose a valid unlock date and time.');
      return;
    }
    let expiryIso: string | null = null;
    if (expiryLocal) {
      const expDate = new Date(expiryLocal);
      if (Number.isNaN(expDate.getTime()) || expDate.getTime() <= unlockDate.getTime()) {
        setError('Expiry time must be after the unlock time.');
        return;
      }
      expiryIso = expDate.toISOString();
    }

    setBusy(true);
    const res = await onSend(text.trim(), unlockDate.toISOString(), expiryIso);
    setBusy(false);
    if (!res.ok) {
      setError(
        res.error === 'user_blocked'
          ? 'Cannot send to a blocked contact.'
          : 'Could not schedule time-locked message.',
      );
      return;
    }
    setText('');
    setExpiryLocal('');
    onClose();
  }

  return (
    <Dialog isOpen={isOpen} onOpenChange={(open) => (open ? null : onClose())} width={440}>
      <form onSubmit={handleSubmit}>
        <VStack gap={4} width="100%">
          <DialogHeader title="Schedule Time-Locked Message" />
          <Text type="supporting" size="sm">
            The recipient cannot open this message before the unlock time. You will be notified immediately when it is opened or if it expires unopened.
          </Text>

          {error && <Banner status="error" title={error} />}

          <TextArea
            label="Message"
            value={text}
            onChange={setText}
            placeholder="Write your encrypted message…"
          />

          <VStack gap={1} width="100%" hAlign="start">
            <label style={{ fontSize: '0.85rem', fontWeight: 500 }}>Unlock time</label>
            <input
              type="datetime-local"
              value={unlockLocal}
              onChange={(e) => setUnlockLocal(e.target.value)}
              required
              style={{
                width: '100%',
                padding: '8px 10px',
                borderRadius: '8px',
                border: '1px solid var(--color-border)',
                backgroundColor: 'var(--color-background-surface)',
                color: 'var(--color-text-primary)',
                font: 'inherit',
              }}
            />
          </VStack>

          <VStack gap={1} width="100%" hAlign="start">
            <label style={{ fontSize: '0.85rem', fontWeight: 500 }}>Expiry time (optional)</label>
            <input
              type="datetime-local"
              value={expiryLocal}
              onChange={(e) => setExpiryLocal(e.target.value)}
              style={{
                width: '100%',
                padding: '8px 10px',
                borderRadius: '8px',
                border: '1px solid var(--color-border)',
                backgroundColor: 'var(--color-background-surface)',
                color: 'var(--color-text-primary)',
                font: 'inherit',
              }}
            />
          </VStack>

          <HStack gap={2} justify="end" width="100%">
            <Button type="button" variant="ghost" label="Cancel" onClick={onClose} />
            <Button type="submit" variant="primary" label="Schedule" isLoading={busy} />
          </HStack>
        </VStack>
      </form>
    </Dialog>
  );
}
