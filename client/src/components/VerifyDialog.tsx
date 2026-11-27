import { useEffect, useState } from 'react';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Text } from '@astryxdesign/core/Text';
import { controller, useChat } from '../state/app.tsx';

export function VerifyDialog({
  chatId,
  isOpen,
  onOpenChange,
}: {
  chatId: string;
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const chat = useChat(chatId);
  const [code, setCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setCode(null);
    void controller.safetyCodeFor(chatId).then(setCode);
  }, [isOpen, chatId]);

  async function confirm() {
    setBusy(true);
    await controller.confirmVerification(chatId);
    setBusy(false);
    onOpenChange(false);
  }

  const isKeyChange = chat?.verification === 'key_changed';
  const alreadyVerified = chat?.verification === 'verified';

  return (
    <Dialog isOpen={isOpen} onOpenChange={onOpenChange} width={420} purpose="form">
      <VStack gap={4}>
        <DialogHeader title={`Safety code · ${chat?.summary.peer.username ?? ''}`} />

        {isKeyChange && <Banner status="warning" title="Security code changed" />}

        <VStack
          padding={4}
          gap={2}
          width="100%"
          hAlign="center"
          style={{
            borderRadius: 'var(--radius-md, 8px)',
            border: '1px solid var(--color-border)',
            fontFamily: 'monospace',
          }}
          data-testid="safety-code"
        >
          {code ? (
            <Text type="code" size="xl">
              {code}
            </Text>
          ) : (
            <Spinner size="md" />
          )}
        </VStack>

        <Text type="supporting" size="sm">
          Compare with {chat?.summary.peer.username}
        </Text>

        <HStack gap={2} justify="end" width="100%">
          <Button variant="secondary" label="Close" onClick={() => onOpenChange(false)} />
          {!alreadyVerified && (
            <Button
              variant="primary"
              label={isKeyChange ? 'Verify again' : 'Mark as verified'}
              isLoading={busy}
              isDisabled={!code}
              onClick={() => void confirm()}
            />
          )}
        </HStack>
      </VStack>
    </Dialog>
  );
}
