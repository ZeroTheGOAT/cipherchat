import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Avatar, AvatarStatusDot } from '@astryxdesign/core/Avatar';
import { Banner } from '@astryxdesign/core/Banner';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Heading } from '@astryxdesign/core/Heading';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { List, ListItem } from '@astryxdesign/core/List';
import { MoreMenu } from '@astryxdesign/core/MoreMenu';
import { Tab, TabList } from '@astryxdesign/core/TabList';
import { Text } from '@astryxdesign/core/Text';
import { useAppState } from '../state/app.tsx';
import { InviteButton } from './InviteButton.tsx';
import { AddContactDialog } from './AddContactDialog.tsx';
import { CreateGroupDialog } from './CreateGroupDialog.tsx';
import { ProfileDialog } from './ProfileDialog.tsx';
import type { ChatState, GroupState } from '../lib/controller.ts';

function sidebarTime(at: number): string {
  const d = new Date(at);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return d.toLocaleDateString([], { day: 'numeric', month: 'short' });
}

function previewLine(c: ChatState, isTyping: boolean): string {
  if (isTyping) return 'typing…';
  if (c.preview) {
    if (c.preview.text) {
      const text = c.preview.text.length > 40 ? c.preview.text.slice(0, 40) + '…' : c.preview.text;
      return c.preview.direction === 'out' ? `You: ${text}` : text;
    }
    return 'Encrypted message';
  }
  if (c.verification === 'key_changed') return 'Security code changed';
  if (c.verification !== 'verified') return 'Unverified';
  return 'No messages yet';
}

function groupPreviewLine(g: GroupState, typingNames: string[]): string {
  if (typingNames.length > 0) return `${typingNames[0]} is typing…`;
  if (g.preview?.text) {
    const text = g.preview.text.length > 36 ? g.preview.text.slice(0, 36) + '…' : g.preview.text;
    return g.preview.direction === 'out' ? `You: ${text}` : `${g.preview.senderUsername}: ${text}`;
  }
  return `${g.summary.members.length} members`;
}

export function ContactSidebar({ isMobile = false }: { isMobile?: boolean }) {
  const state = useAppState();
  const navigate = useNavigate();
  const { chatId: activeChatId, groupId: activeGroupId } = useParams();
  const [addOpen, setAddOpen] = useState(false);
  const [groupOpen, setGroupOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [tab, setTab] = useState<'all' | 'chats' | 'groups'>('all');

  const showChats = tab === 'all' || tab === 'chats';
  const showGroups = tab === 'all' || tab === 'groups';

  const visibleChats = showChats ? state.chats : [];
  const visibleGroups = showGroups ? state.groups : [];
  const totalVisible = visibleChats.length + visibleGroups.length;

  return (
    <VStack
      width="100%"
      minHeight="100dvh"
      height="100dvh"
      maxWidth={isMobile ? undefined : 360}
      gap={0}
      style={isMobile ? undefined : { borderInlineEnd: '1px solid var(--color-border)' }}
    >
      <HStack padding={4} justify="between" align="center" width="100%">
        <HStack gap={3} align="center">
          <Avatar
            name={state.user?.username ?? '?'}
            size="md"
            onClick={() => setAccountOpen(true)}
          />
          <VStack gap={0} hAlign="start">
            <Heading level={2}>CipherChat</Heading>
            <Text type="supporting" size="sm">
              @{state.user?.username ?? ''}
            </Text>
          </VStack>
        </HStack>
        <InviteButton renderTrigger={(openInvite) => (
          <MoreMenu
            label="Chat actions"
            alignment="end"
            items={[
              { label: 'Invite', onClick: openInvite },
              { label: 'Add contact', onClick: () => setAddOpen(true) },
              { label: 'Create group', onClick: () => setGroupOpen(true) },
            ]}
          />
        )} />
      </HStack>

      {!state.socketConnected && state.chatsLoaded && (
        <VStack padding={2} width="100%">
          <Banner status="warning" title="Reconnecting…" />
        </VStack>
      )}

      <TabList value={tab} onChange={(v) => setTab(v as 'all' | 'chats' | 'groups')} layout="fill" hasDivider>
        <Tab value="all" label="All" />
        <Tab value="chats" label="Direct" />
        <Tab value="groups" label="Groups" />
      </TabList>

      {totalVisible === 0 ? (
        <EmptyState title={tab === 'groups' ? 'No groups yet' : 'No chats yet'} />
      ) : (
        <VStack isScrollable padding={2} gap={1} width="100%" style={{ flex: 1 }}>
          <List>
            {visibleChats.map((c) => {
              const online = !!state.presence[c.summary.peer.id]?.online;
              const isTyping = (state.typingByChat[c.summary.chatId]?.length ?? 0) > 0;
              return (
                <ListItem
                  key={c.summary.chatId}
                  itemKey={c.summary.chatId}
                  label={c.summary.peer.username}
                  description={previewLine(c, isTyping)}
                  startContent={
                    <Avatar
                      name={c.summary.peer.username}
                      size="md"
                      status={online ? <AvatarStatusDot variant="success" label="Online" /> : undefined}
                    />
                  }
                  endContent={
                    c.preview ? (
                      <Text type="supporting" size="sm">
                        {sidebarTime(c.preview.at)}
                      </Text>
                    ) : undefined
                  }
                  isSelected={activeChatId === c.summary.chatId}
                  onClick={() => navigate(`/chat/${c.summary.chatId}`)}
                />
              );
            })}

            {visibleGroups.map((g) => {
              const typingNames = (state.typingByChat[g.summary.groupId] ?? []).map((t) => t.username);
              return (
                <ListItem
                  key={g.summary.groupId}
                  itemKey={g.summary.groupId}
                  label={g.summary.name}
                  description={groupPreviewLine(g, typingNames)}
                  startContent={<Avatar name={g.summary.name} shape="rounded" size="md" />}
                  endContent={
                    g.preview ? (
                      <Text type="supporting" size="sm">
                        {sidebarTime(g.preview.at)}
                      </Text>
                    ) : undefined
                  }
                  isSelected={activeGroupId === g.summary.groupId}
                  onClick={() => navigate(`/group/${g.summary.groupId}`)}
                />
              );
            })}
          </List>
        </VStack>
      )}

      <AddContactDialog isOpen={addOpen} onClose={() => setAddOpen(false)} />
      <CreateGroupDialog isOpen={groupOpen} onClose={() => setGroupOpen(false)} />
      <ProfileDialog isOpen={accountOpen} onClose={() => setAccountOpen(false)} />
    </VStack>
  );
}
