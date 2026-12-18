import { useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Avatar, AvatarStatusDot } from '@astryxdesign/core/Avatar';
import { Banner } from '@astryxdesign/core/Banner';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Heading } from '@astryxdesign/core/Heading';
import { IconButton } from '@astryxdesign/core/IconButton';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { List, ListItem } from '@astryxdesign/core/List';
import { MoreMenu } from '@astryxdesign/core/MoreMenu';
import { Tab, TabList } from '@astryxdesign/core/TabList';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { controller, useAppState } from '../state/app.tsx';
import { InviteButton } from './InviteButton.tsx';
import { AddContactDialog } from './AddContactDialog.tsx';
import { CreateGroupDialog } from './CreateGroupDialog.tsx';
import { ProfileDialog } from './ProfileDialog.tsx';
import { CypherChatLogo, PinIcon, PlusIcon, SearchIcon, XIcon } from './Icons.tsx';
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
  const [query, setQuery] = useState('');

  const showChats = tab === 'all' || tab === 'chats';
  const showGroups = tab === 'all' || tab === 'groups';
  const pinnedSet = useMemo(() => new Set(state.pinnedChats), [state.pinnedChats]);
  const q = query.trim().toLowerCase();

  const visibleChats = useMemo(() => {
    if (!showChats) return [];
    const filtered = q
      ? state.chats.filter(
          (c) =>
            c.summary.peer.username.toLowerCase().includes(q) ||
            (c.preview?.text ?? '').toLowerCase().includes(q),
        )
      : state.chats;
    return [...filtered].sort((a, b) => {
      const aPin = pinnedSet.has(a.summary.chatId) ? 1 : 0;
      const bPin = pinnedSet.has(b.summary.chatId) ? 1 : 0;
      if (aPin !== bPin) return bPin - aPin;
      return (b.preview?.at ?? 0) - (a.preview?.at ?? 0);
    });
  }, [showChats, state.chats, q, pinnedSet]);

  const visibleGroups = useMemo(() => {
    if (!showGroups) return [];
    const filtered = q
      ? state.groups.filter(
          (g) =>
            g.summary.name.toLowerCase().includes(q) ||
            (g.preview?.text ?? '').toLowerCase().includes(q),
        )
      : state.groups;
    return [...filtered].sort((a, b) => {
      const aPin = pinnedSet.has(a.summary.groupId) ? 1 : 0;
      const bPin = pinnedSet.has(b.summary.groupId) ? 1 : 0;
      if (aPin !== bPin) return bPin - aPin;
      return (b.preview?.at ?? 0) - (a.preview?.at ?? 0);
    });
  }, [showGroups, state.groups, q, pinnedSet]);

  const totalVisible = visibleChats.length + visibleGroups.length;

  return (
    <VStack
      width="100%"
      minHeight="100dvh"
      height="100dvh"
      maxWidth={isMobile ? undefined : 360}
      gap={0}
      style={{
        position: 'relative',
        ...(isMobile ? {} : { borderInlineEnd: '1px solid var(--color-border)' }),
      }}
    >
      <HStack padding={4} justify="between" align="center" width="100%">
        <HStack gap={3} align="center">
          <Avatar
            name={state.user?.username ?? '?'}
            size="md"
            onClick={() => setAccountOpen(true)}
          />
          <VStack gap={0} hAlign="start">
            <HStack gap={1} align="center">
              <CypherChatLogo size={18} />
              <Heading level={2}>CypherChat</Heading>
            </HStack>
            <Text type="supporting" size="sm">
              @{state.user?.username ?? ''}
            </Text>
          </VStack>
        </HStack>
        <InviteButton
          renderTrigger={(openInvite) => (
            <MoreMenu
              label="Chat actions"
              alignment="end"
              items={[
                { label: 'Invite link', onClick: openInvite },
                { label: 'Add contact', onClick: () => setAddOpen(true) },
                { label: 'Create group', onClick: () => setGroupOpen(true) },
                { label: 'Profile & Settings', onClick: () => setAccountOpen(true) },
              ]}
            />
          )}
        />
      </HStack>

      {/* Search bar */}
      <div style={{ padding: '0 16px 10px', width: '100%' }}>
        <HStack gap={1} align="center" width="100%">
          <SearchIcon width={15} height={15} style={{ opacity: 0.6, flexShrink: 0 }} />
          <div style={{ flex: 1 }}>
            <TextInput
              label="Search chats" isLabelHidden
              placeholder="Search chats…"
              value={query}
              onChange={setQuery}
            />
          </div>
          {query && (
            <IconButton
              variant="ghost"
              size="sm"
              label="Clear search"
              icon={<XIcon width={15} height={15} />}
              onClick={() => setQuery('')}
            />
          )}
        </HStack>
      </div>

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
        <EmptyState title={q ? 'No matching chats' : tab === 'groups' ? 'No groups yet' : 'No chats yet'} />
      ) : (
        <VStack isScrollable padding={2} gap={1} width="100%" style={{ flex: 1, paddingBottom: '76px' }}>
          <List>
            {visibleChats.map((c) => {
              const online = !!state.presence[c.summary.peer.id]?.online;
              const isTyping = (state.typingByChat[c.summary.chatId]?.length ?? 0) > 0;
              const isPinned = pinnedSet.has(c.summary.chatId);
              const unread = state.unreadCounts[c.summary.chatId] ?? 0;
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
                    <HStack gap={1} align="center">
                      <VStack gap={1} hAlign="end">
                        {c.preview && (
                          <Text type="supporting" size="sm">
                            {sidebarTime(c.preview.at)}
                          </Text>
                        )}
                        <HStack gap={1} align="center">
                          {isPinned && <PinIcon width={12} height={12} style={{ opacity: 0.6 }} />}
                          {unread > 0 && (
                            <span
                              aria-label={`${unread} unread`}
                              style={{
                                minWidth: '18px',
                                height: '18px',
                                padding: '0 5px',
                                borderRadius: '999px',
                                background: 'var(--color-text-primary, #111)',
                                color: 'var(--color-surface, #fff)',
                                fontSize: '0.7rem',
                                fontWeight: 600,
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                              }}
                            >
                              {unread > 99 ? '99+' : unread}
                            </span>
                          )}
                        </HStack>
                      </VStack>
                      <div onClick={(e) => e.stopPropagation()}>
                        <MoreMenu
                          label={`Options for ${c.summary.peer.username}`}
                          alignment="end"
                          items={[
                            {
                              label: isPinned ? 'Unpin chat' : 'Pin chat',
                              onClick: () => controller.togglePinChat(c.summary.chatId),
                            },
                            {
                              label: 'Block user',
                              onClick: () => void controller.blockUser({ userId: c.summary.peer.id }),
                            },
                          ]}
                        />
                      </div>
                    </HStack>
                  }
                  isSelected={activeChatId === c.summary.chatId}
                  onClick={() => navigate(`/chat/${c.summary.chatId}`)}
                />
              );
            })}

            {visibleGroups.map((g) => {
              const typingNames = (state.typingByChat[g.summary.groupId] ?? []).map((t) => t.username);
              const isPinned = pinnedSet.has(g.summary.groupId);
              const unread = state.unreadCounts[g.summary.groupId] ?? 0;
              return (
                <ListItem
                  key={g.summary.groupId}
                  itemKey={g.summary.groupId}
                  label={g.summary.name}
                  description={groupPreviewLine(g, typingNames)}
                  startContent={<Avatar name={g.summary.name} size="md" />}
                  endContent={
                    <HStack gap={1} align="center">
                      <VStack gap={1} hAlign="end">
                        {g.preview && (
                          <Text type="supporting" size="sm">
                            {sidebarTime(g.preview.at)}
                          </Text>
                        )}
                        <HStack gap={1} align="center">
                          {isPinned && <PinIcon width={12} height={12} style={{ opacity: 0.6 }} />}
                          {unread > 0 && (
                            <span
                              aria-label={`${unread} unread`}
                              style={{
                                minWidth: '18px',
                                height: '18px',
                                padding: '0 5px',
                                borderRadius: '999px',
                                background: 'var(--color-text-primary, #111)',
                                color: 'var(--color-surface, #fff)',
                                fontSize: '0.7rem',
                                fontWeight: 600,
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                              }}
                            >
                              {unread > 99 ? '99+' : unread}
                            </span>
                          )}
                        </HStack>
                      </VStack>
                      <div onClick={(e) => e.stopPropagation()}>
                        <MoreMenu
                          label={`Options for ${g.summary.name}`}
                          alignment="end"
                          items={[
                            {
                              label: isPinned ? 'Unpin group' : 'Pin group',
                              onClick: () => controller.togglePinChat(g.summary.groupId),
                            },
                          ]}
                        />
                      </div>
                    </HStack>
                  }
                  isSelected={activeGroupId === g.summary.groupId}
                  onClick={() => navigate(`/group/${g.summary.groupId}`)}
                />
              );
            })}
          </List>
        </VStack>
      )}

      {/* Floating New Chat button */}
      <button
        type="button"
        aria-label="New chat"
        title="New chat"
        onClick={() => setAddOpen(true)}
        style={{
          position: 'absolute',
          right: '16px',
          bottom: '18px',
          width: '48px',
          height: '48px',
          borderRadius: '50%',
          border: '1px solid var(--color-border)',
          background: 'var(--color-text-primary, #111)',
          color: 'var(--color-surface, #fff)',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          cursor: 'pointer',
          boxShadow: '0 4px 12px rgba(0, 0, 0, 0.14)',
        }}
      >
        <PlusIcon width={20} height={20} />
      </button>

      <AddContactDialog isOpen={addOpen} onClose={() => setAddOpen(false)} />
      <CreateGroupDialog isOpen={groupOpen} onClose={() => setGroupOpen(false)} />
      <ProfileDialog isOpen={accountOpen} onClose={() => setAccountOpen(false)} />
    </VStack>
  );
}
