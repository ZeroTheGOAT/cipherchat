import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { TextInput } from '@astryxdesign/core/TextInput';
import { controller } from '../state/app.tsx';

export function AddContactDialog({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  const [username, setUsername] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function close() {
    setUsername('');
    setError(null);
    setBusy(false);
    onClose();
  }

  async function submit() {
    const uname = username.trim();
    if (uname.length < 3) {
      setError('Enter a valid username (3–20 characters).');
      return;
    }
    setBusy(true);
    setError(null);
    const res = await controller.startChatWith(uname);
    setBusy(false);
    if (res.error) {
      setError(
        res.error === 'user_not_found'
          ? `No user found named "${uname.toLowerCase()}".`
          : res.error === 'cannot_chat_with_self'
            ? 'You cannot start a chat with yourself.'
            : 'Could not start chat. Try again.',
      );
      return;
    }
    close();
    if (res.chatId) navigate(`/chat/${res.chatId}`);
  }

  return (
    <Dialog isOpen={isOpen} onOpenChange={(open) => (open ? null : close())} width={400}>
      <VStack gap={4}>
        <DialogHeader title="New chat" />
        {error ? <Banner status="error" title={error} /> : null}
        <TextInput
          label="Username"
          value={username}
          onChange={setUsername}
          placeholder="e.g. priya_k"
          onKeyDown={(e: { key: string }) => {
            if (e.key === 'Enter') void submit();
          }}
        />
        <HStack gap={2} justify="end" width="100%">
          <Button variant="secondary" label="Cancel" onClick={close} />
          <Button variant="primary" label="Start chat" isLoading={busy} onClick={() => void submit()} />
        </HStack>
      </VStack>
    </Dialog>
  );
}
