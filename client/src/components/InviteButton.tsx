import { useState, type ReactNode } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Tab, TabList } from '@astryxdesign/core/TabList';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useAppState, controller } from '../state/app.tsx';
import { QrCode } from './QrCode.tsx';

/**
 * Invite button & dialog with scannable QR code and optional local-network
 * (Wi-Fi / hotspot) URL switching for offline LAN demos.
 */
export function InviteButton({
  label = 'Invite',
  width,
  variant = 'primary',
  renderTrigger,
}: {
  label?: string;
  width?: string;
  variant?: 'primary' | 'secondary';
  renderTrigger?: (open: () => void) => ReactNode;
}) {
  const state = useAppState();
  const [inviteOpen, setInviteOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [hostMode, setHostMode] = useState<'current' | 'lan'>('current');

  async function openInvite() {
    await controller.createInvite();
    if (!state.networkInfo) void controller.fetchNetworkInfo();
    setCopied(false);
    setHostMode('current');
    setInviteOpen(true);
  }

  function closeInvite() {
    setInviteOpen(false);
    controller.clearInvite();
  }

  const lanIp = state.networkInfo?.lanIps[0] ?? null;
  const currentPort = window.location.port ? `:${window.location.port}` : '';
  const origin =
    hostMode === 'lan' && lanIp
      ? `${window.location.protocol}//${lanIp}${currentPort}`
      : window.location.origin;
  const inviteUrl = state.inviteToken ? `${origin}/invite/${state.inviteToken}` : '';

  async function copyInvite() {
    try {
      await navigator.clipboard.writeText(inviteUrl);
      setCopied(true);
    } catch {
      // clipboard unavailable
    }
  }

  return (
    <>
      {renderTrigger
        ? renderTrigger(() => void openInvite())
        : <Button variant={variant} label={label} onClick={() => void openInvite()} width={width} />}
      <Dialog isOpen={inviteOpen} onOpenChange={(open) => (open ? null : closeInvite())} width={420}>
        <VStack gap={4} hAlign="center">
          <DialogHeader title="Invite to CipherChat" />

          {lanIp && (
            <TabList value={hostMode} onChange={(v) => { setHostMode(v as 'current' | 'lan'); setCopied(false); }} layout="fill">
              <Tab value="current" label="Standard link" />
              <Tab value="lan" label={`Local Wi-Fi (${lanIp})`} />
            </TabList>
          )}

          {inviteUrl && <QrCode value={inviteUrl} size={184} />}

          <TextInput label="Invite link" value={inviteUrl} onChange={() => {}} isDisabled={!inviteUrl} />

          <Text type="supporting" size="sm">
            Expires in 48 hours
          </Text>

          <HStack gap={2} justify="end" width="100%">
            <Button variant="secondary" label="Close" onClick={closeInvite} />
            <Button variant="primary" label={copied ? 'Copied!' : 'Copy link'} onClick={() => void copyInvite()} />
          </HStack>
        </VStack>
      </Dialog>
    </>
  );
}
