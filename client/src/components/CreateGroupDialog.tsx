import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { Avatar } from '@astryxdesign/core/Avatar';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { controller, useAppState } from '../state/app.tsx';

export function CreateGroupDialog({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  const state = useAppState();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [extraUsernames, setExtraUsernames] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function reset() {
    setName('');
    setSelected([]);
    setExtraUsernames('');
    setError(null);
  }

  function handleClose() {
    reset();
    onClose();
  }

  function toggleContact(username: string, checked: boolean) {
    setSelected((prev) => (checked ? [...new Set([...prev, username])] : prev.filter((u) => u !== username)));
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError('Enter a group name.');
      return;
    }
    const extras = extraUsernames
      .split(/[\s,]+/)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    const allMembers = [...new Set([...selected, ...extras])];
    if (allMembers.length === 0) {
      setError('Select or enter at least one member.');
      return;
    }

    setBusy(true);
    const res = await controller.createGroup(trimmedName, allMembers);
    setBusy(false);
    if (res.error || !res.groupId) {
      setError(
        res.error === 'need_at_least_one_member'
          ? 'No matching usernames found.'
          : 'Could not create group. Try again.',
      );
      return;
    }
    handleClose();
    navigate(`/group/${res.groupId}`);
  }

  return (
    <Dialog isOpen={isOpen} onOpenChange={(open) => (open ? null : handleClose())} width={440}>
      <form onSubmit={onSubmit}>
        <VStack gap={4}>
          <DialogHeader title="New group" />
          <TextInput
            label="Group name"
            value={name}
            onChange={setName}
            placeholder="e.g. Study Group"
          />

          {state.chats.length > 0 && (
            <VStack gap={2} width="100%" hAlign="start">
              <Text type="label">Members</Text>
              <VStack gap={2} width="100%" isScrollable style={{ maxHeight: 160 }}>
                {state.chats.map((c) => {
                  const uname = c.summary.peer.username;
                  const checked = selected.includes(uname);
                  return (
                    <HStack key={c.summary.chatId} gap={2} align="center" width="100%">
                      <Avatar name={uname} size="sm" />
                      <CheckboxInput
                        label={uname}
                        value={checked}
                        onChange={(v) => toggleContact(uname, v)}
                      />
                    </HStack>
                  );
                })}
              </VStack>
            </VStack>
          )}

          <TextInput
            label="Add by username"
            value={extraUsernames}
            onChange={setExtraUsernames}
            placeholder="alice, bob"
          />

          {error && <Banner status="error" title={error} />}

          <HStack gap={2} justify="end" width="100%">
            <Button variant="secondary" label="Cancel" onClick={handleClose} />
            <Button type="submit" variant="primary" label="Create group" isLoading={busy} />
          </HStack>
        </VStack>
      </form>
    </Dialog>
  );
}
