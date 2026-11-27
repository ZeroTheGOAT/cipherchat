import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { Avatar } from '@astryxdesign/core/Avatar';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Divider } from '@astryxdesign/core/Divider';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { List, ListItem } from '@astryxdesign/core/List';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useToast } from '@astryxdesign/core/Toast';
import { controller, useAppState, useGroup } from '../state/app.tsx';

export function GroupInfoDialog({
  groupId,
  isOpen,
  onClose,
}: {
  groupId: string;
  isOpen: boolean;
  onClose: () => void;
}) {
  const group = useGroup(groupId);
  const state = useAppState();
  const navigate = useNavigate();
  const showToast = useToast();
  const [username, setUsername] = useState('');
  const [busy, setBusy] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!group) return null;

  async function onAdd(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const uname = username.trim().toLowerCase();
    if (!uname) return;
    setBusy(true);
    const res = await controller.addGroupMember(groupId, uname);
    setBusy(false);
    if (!res.ok) {
      setError(res.error === 'user_not_found' ? 'No user found with that username.' : 'Could not add member.');
      return;
    }
    setUsername('');
    showToast({ body: `Added ${uname}` });
  }

  async function onLeave() {
    setLeaving(true);
    const res = await controller.leaveGroup(groupId);
    setLeaving(false);
    if (res.ok) {
      onClose();
      navigate('/', { replace: true });
    }
  }

  return (
    <Dialog isOpen={isOpen} onOpenChange={(open) => (open ? null : onClose())} width={440}>
      <VStack gap={4}>
        <DialogHeader title={group.summary.name} />

        <VStack gap={2} width="100%" hAlign="start">
          <Text type="label">Members ({group.summary.members.length})</Text>
          <VStack width="100%" isScrollable style={{ maxHeight: 200 }}>
            <List>
              {group.summary.members.map((m) => (
                <ListItem
                  key={m.user.id}
                  itemKey={m.user.id}
                  label={m.user.id === state.user?.id ? `${m.user.username} (You)` : m.user.username}
                  description={m.role === 'admin' ? 'Admin' : undefined}
                  startContent={<Avatar name={m.user.username} size="sm" />}
                />
              ))}
            </List>
          </VStack>
        </VStack>

        <Divider />

        <form onSubmit={onAdd} style={{ width: '100%' }}>
          <VStack gap={2} width="100%">
            <TextInput
              label="Add member"
              value={username}
              onChange={setUsername}
              placeholder="Enter username"
            />
            {error && <Banner status="error" title={error} />}
            <HStack gap={2} justify="end" width="100%">
              <Button type="submit" variant="primary" size="sm" label="Add" isLoading={busy} />
            </HStack>
          </VStack>
        </form>

        <Divider />

        <HStack justify="between" width="100%">
          <Button variant="destructive" size="sm" label="Leave group" isLoading={leaving} onClick={() => void onLeave()} />
          <Button variant="secondary" size="sm" label="Close" onClick={onClose} />
        </HStack>
      </VStack>
    </Dialog>
  );
}
