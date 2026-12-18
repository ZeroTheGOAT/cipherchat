import { useState } from 'react';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Switch } from '@astryxdesign/core/Switch';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Text } from '@astryxdesign/core/Text';
import { DownloadIcon } from './Icons.tsx';

interface RecoveryKeysDialogProps {
  isOpen: boolean;
  username: string;
  keys: string[];
  title?: string;
  onClose: () => void;
}

export function RecoveryKeysDialog({
  isOpen,
  username,
  keys,
  title = 'Save Your Security Keys',
  onClose,
}: RecoveryKeysDialogProps) {
  const [copied, setCopied] = useState(false);
  const [confirmed, setConfirmed] = useState(false);

  const formattedText = [
    `CypherChat Account Security Keys (@${username})`,
    `Generated: ${new Date().toISOString()}`,
    '',
    'Keep these keys in a safe place. Each key can be used once to recover your account.',
    'If you lose these keys and forget your password, you lose access to your account.',
    '',
    ...keys.map((k, idx) => `${idx + 1}. ${k}`),
  ].join('\n');

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(keys.join('\n'));
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore clipboard errors
    }
  }

  function handleDownload() {
    const blob = new Blob([formattedText], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `cypherchat-security-keys-${username}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <Dialog isOpen={isOpen} onOpenChange={(open) => (!open && confirmed ? onClose() : undefined)} width={480} maxHeight="85dvh">
      <VStack gap={4} width="100%">
        <DialogHeader title={title} />
        <Banner
          status="warning"
          title="Save these security keys now. If you lose them, you lose access to your account."
          description="CypherChat has no password-reset email. These one-time keys are the only way to recover your account."
        />

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
            gap: '8px',
            width: '100%',
            padding: '12px',
            borderRadius: '8px',
            border: '1px solid var(--color-border)',
            backgroundColor: 'var(--color-background-surface)',
            color: 'var(--color-text-primary)',
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
            fontSize: '0.85rem',
          }}
        >
          {keys.map((k) => (
            <div key={k} style={{ padding: '4px 6px', letterSpacing: '0.04em' }}>
              {k}
            </div>
          ))}
        </div>

        <HStack gap={2} width="100%">
          <Button
            variant="secondary"
            size="sm"
            label={copied ? 'Copied' : 'Copy all'}
            onClick={() => void handleCopy()}
          />
          <Button
            variant="secondary"
            size="sm"
            label="Download (.txt)"
            icon={<DownloadIcon />}
            onClick={handleDownload}
          />
        </HStack>

        <Switch
          label="I have saved my security keys in a safe place"
          value={confirmed}
          onChange={setConfirmed}
        />

        <HStack justify="end" width="100%">
          <Button
            variant="primary"
            label="Continue"
            isDisabled={!confirmed}
            onClick={() => {
              setConfirmed(false);
              onClose();
            }}
          />
        </HStack>
      </VStack>
    </Dialog>
  );
}
