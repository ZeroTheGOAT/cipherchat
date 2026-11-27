import { useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Center } from '@astryxdesign/core/Center';
import { VStack } from '@astryxdesign/core/Layout';
import { Heading } from '@astryxdesign/core/Heading';
import { Text } from '@astryxdesign/core/Text';
import { controller } from '../state/app.tsx';

/**
 * Missing-key screen. Keys live in one browser profile's IndexedDB; a new
 * or cleared profile cannot decrypt anything. The only recovery is a fresh
 * key bundle — which every contact will see as a key change requiring
 * re-verification. This trade-off is documented in the project report.
 */
export function MissingKeysPage() {
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);

  async function regenerate() {
    setBusy(true);
    await controller.regenerateKeys();
    setBusy(false);
  }

  return (
    <Center height="100dvh" padding={4}>
      <Card width="100%" maxWidth={420} padding={5}>
        <VStack gap={4}>
          <Heading level={1}>This browser has no keys</Heading>
          <Text type="supporting">
            New encryption keys are needed on this device. Previous messages won't appear here.
          </Text>
          {!confirming ? (
            <VStack gap={2}>
              <Button variant="primary" label="Use this browser anyway" onClick={() => setConfirming(true)} width="100%" />
              <Button variant="ghost" label="Sign out" onClick={() => void controller.logout()} width="100%" />
            </VStack>
          ) : (
            <VStack gap={2}>
              <Text type="supporting">Generate new keys on this device?</Text>
              <Button
                variant="destructive"
                label="Yes, generate new keys"
                isLoading={busy}
                onClick={() => void regenerate()}
                width="100%"
              />
              <Button variant="ghost" label="Cancel" onClick={() => setConfirming(false)} width="100%" />
            </VStack>
          )}
        </VStack>
      </Card>
    </Center>
  );
}
