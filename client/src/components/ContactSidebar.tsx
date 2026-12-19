import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Avatar, AvatarStatusDot } from '@astryxdesign/core/Avatar';
import { Button } from '@astryxdesign/core/Button';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { Banner } from '@astryxdesign/core/Banner';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Heading } from '@astryxdesign/core/Heading';
import { IconButton } from '@astryxdesign/core/IconButton';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { List, ListItem } from '@astryxdesign/core/List';
import { MoreMenu } from '@astryxdesign/core/MoreMenu';
import { Tab, TabList } from '@astryxdesign/core/TabList';
import { useToast } from '@astryxdesign/core/Toast';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { controller, useAppState } from '../state/app.tsx';
import { InviteButton } from './InviteButton.tsx';
import { AddContactDialog } from './AddContactDialog.tsx';
import { CreateGroupDialog } from './CreateGroupDialog.tsx';
import { ProfileDialog } from './ProfileDialog.tsx';
import { CypherChatLogo, PinIcon, PlusIcon, SearchIcon, XIcon } from './Icons.tsx';
import type { ChatState, GroupState } from '../lib/controller.ts';

type InboxTab = 'all' | 'chats' | 'groups';

const OPEN_HIDDEN_CHATS_EVENT = 'cc:open-hidden-chats';
function parseHiddenTrigger(raw: string): { matched: boolean; filter: string } {
  const m = /^\s*#\s*hidden(?:\s+(.*))?$/i.exec(raw);
  if (!m) return { matched: false, filter: '' };
  return { matched: true, filter: (m[1] ?? '').trim() };
}
const HIDDEN_HINT = 'Chat hidden. Type #hidden in search or open Settings → Privacy to view.';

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
  const showToast = useToast();
  const navigate = useNavigate();
  const { chatId: activeChatId, groupId: activeGroupId } = useParams();
  const [addOpen, setAddOpen] = useState(false);
  const [groupOpen, setGroupOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<'profile' | 'appearance'>('profile');
  const [hiddenView, setHiddenView] = useState(false);
  const [tab, setTab] = useState<InboxTab>('all');
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [query, setQuery] = useState('');

  const triggerMatch = parseHiddenTrigger(query);
  const onHiddenTab = hiddenView || triggerMatch.matched;
  const showChats = tab === 'all' || tab === 'chats' || onHiddenTab;
  const showGroups = tab === 'all' || tab === 'groups' || onHiddenTab;
  const pinnedSet = useMemo(() => new Set(state.pinnedChats), [state.pinnedChats]);
  const hiddenSet = useMemo(() => new Set(state.hiddenChats), [state.hiddenChats]);
  const hiddenCount = useMemo(
    () =>
      state.chats.filter((c) => hiddenSet.has(c.summary.chatId)).length +
      state.groups.filter((g) => hiddenSet.has(g.summary.groupId)).length,
    [state.chats, state.groups, hiddenSet],
  );
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  const exitSelectMode = () => {
    setSelectMode(false);
    setSelectedIds([]);
  };
  const toggleSelected = (id: string) =>
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  useEffect(() => {
    if (!selectMode) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSelectMode(false);
        setSelectedIds([]);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectMode]);

  const applyBulkHidden = () => {
    if (selectedIds.length === 0) return;
    controller.setChatsHidden(selectedIds, !onHiddenTab);
    if (!onHiddenTab) showToast({ body: HIDDEN_HINT });
    exitSelectMode();
  };
  const toggleHiddenWithHint = (id: string) => {
    const wasHidden = hiddenSet.has(id);
    controller.toggleHideChat(id);
    if (!wasHidden) showToast({ body: HIDDEN_HINT });
  };
  const openHiddenView = () => {
    setHiddenView(true);
    setQuery('');
    exitSelectMode();
  };
  const closeHiddenView = () => {
    setHiddenView(false);
    setQuery('');
    exitSelectMode();
  };
  const openSettings = (initial: 'profile' | 'appearance') => {
    setSettingsTab(initial);
    setAccountOpen(true);
  };

  const handleSearchChange = (next: string) => {
    const parsed = parseHiddenTrigger(next);
    if (parsed.matched) {
      setHiddenView(true);
      exitSelectMode();
      // Keep any trailing search term (e.g. "#hidden alice" -> "alice"), clear bare "#hidden"
      setQuery(parsed.filter);
      return;
    }
    setQuery(next);
  };

  // Fallback safeguard for IME / programmatic input changes that set "#hidden"
  useEffect(() => {
    const parsed = parseHiddenTrigger(query);
    if (parsed.matched) {
      setHiddenView(true);
      exitSelectMode();
      setQuery(parsed.filter);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  // Settings → Privacy → Hidden chats asks the inbox to open the Hidden chats view.
  useEffect(() => {
    const onOpen = () => {
      setAccountOpen(false);
      setHiddenView(true);
      setQuery('');
      setSelectMode(false);
      setSelectedIds([]);
    };
    window.addEventListener(OPEN_HIDDEN_CHATS_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_HIDDEN_CHATS_EVENT, onOpen);
  }, []);
  const q = (triggerMatch.matched ? triggerMatch.filter : query).trim().toLowerCase();

  const visibleChats = useMemo(() => {
    if (!showChats) return [];
    const inTab = state.chats.filter((c) => hiddenSet.has(c.summary.chatId) === onHiddenTab);
    const filtered = q
      ? inTab.filter(
          (c) =>
            c.summary.peer.username.toLowerCase().includes(q) ||
            (c.preview?.text ?? '').toLowerCase().includes(q),
        )
      : inTab;
    return [...filtered].sort((a, b) => {
      const aPin = pinnedSet.has(a.summary.chatId) ? 1 : 0;
      const bPin = pinnedSet.has(b.summary.chatId) ? 1 : 0;
      if (aPin !== bPin) return bPin - aPin;
      return (b.preview?.at ?? 0) - (a.preview?.at ?? 0);
    });
  }, [showChats, onHiddenTab, state.chats, q, pinnedSet, hiddenSet]);

  const visibleGroups = useMemo(() => {
    if (!showGroups) return [];
    const inTab = state.groups.filter((g) => hiddenSet.has(g.summary.groupId) === onHiddenTab);
    const filtered = q
      ? inTab.filter(
          (g) =>
            g.summary.name.toLowerCase().includes(q) ||
            (g.preview?.text ?? '').toLowerCase().includes(q),
        )
      : inTab;
    return [...filtered].sort((a, b) => {
      const aPin = pinnedSet.has(a.summary.groupId) ? 1 : 0;
      const bPin = pinnedSet.has(b.summary.groupId) ? 1 : 0;
      if (aPin !== bPin) return bPin - aPin;
      return (b.preview?.at ?? 0) - (a.preview?.at ?? 0);
    });
  }, [showGroups, onHiddenTab, state.groups, q, pinnedSet, hiddenSet]);

  const totalVisible = visibleChats.length + visibleGroups.length;

  return (
    <VStack
      width="100%"
      minHeight="100dvh"
      height="100dvh"
      maxWidth={isMobile ? undefined : 360}
      gap={0}
      className="cc-inbox-sidebar"
      style={{
        position: 'relative',
        backgroundColor: 'var(--cc-sidebar-bg)',
        ...(isMobile ? {} : { borderInlineEnd: '1px solid var(--color-border)' }),
      }}
    >
      <HStack padding={4} justify="between" align="center" width="100%">
        <HStack gap={3} align="center">
          <Avatar
            name={state.user?.username ?? '?'}
            size="md"
            onClick={() => openSettings('profile')}
          />
          <VStack gap={0} hAlign="start">
            <HStack gap={1} align="center">
              <span className="cc-brand-logo" style={{ display: "inline-flex" }}><CypherChatLogo size={18} /></span>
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
                {
                  label: 'Select chats',
                  onClick: () => {
                    setSelectedIds([]);
                    setSelectMode(true);
                  },
                },
                { label: 'Add contact', onClick: () => setAddOpen(true) },
                { label: 'Create group', onClick: () => setGroupOpen(true) },
                { label: 'App theme', onClick: () => openSettings('appearance') },
                { label: 'Profile & Settings', onClick: () => openSettings('profile') },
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
              onChange={handleSearchChange}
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

      {onHiddenTab ? (
        <HStack
          gap={2}
          align="center"
          justify="between"
          width="100%"
          role="toolbar"
          aria-label="Hidden chats"
          style={{ padding: '6px 12px 6px 16px', borderBottom: '1px solid var(--color-border)' }}
        >
          <Text size="sm" weight="medium">
            Hidden chats{hiddenCount > 0 ? ` (${hiddenCount})` : ''}
          </Text>
          <HStack gap={1} align="center">
            {!selectMode && hiddenCount > 0 && (
              <Button
                variant="ghost"
                size="sm"
                label="Select"
                onClick={() => {
                  setSelectedIds([]);
                  setSelectMode(true);
                }}
              />
            )}
            <Button variant="secondary" size="sm" label="Done" onClick={closeHiddenView} />
          </HStack>
        </HStack>
      ) : (
        <TabList
          value={tab}
          onChange={(v) => {
            setTab(v as InboxTab);
            setSelectedIds([]);
          }}
          layout="fill"
          hasDivider
        >
          <Tab value="all" label="All" />
          <Tab value="chats" label="Direct" />
          <Tab value="groups" label="Groups" />
        </TabList>
      )}

      {selectMode && (
        <HStack
          gap={2}
          align="center"
          justify="between"
          width="100%"
          role="toolbar"
          aria-label="Select chats actions"
          style={{
            padding: '8px 12px',
            borderBottom: '1px solid var(--color-border)',
            background: 'var(--color-background-surface)',
          }}
        >
          <Text size="sm" weight="medium">
            {selectedIds.length} selected
          </Text>
          <HStack gap={1} align="center">
            <Button
              variant="secondary"
              size="sm"
              label={onHiddenTab ? 'Unhide' : 'Hide'}
              isDisabled={selectedIds.length === 0}
              onClick={applyBulkHidden}
            />
            <Button variant="ghost" size="sm" label="Cancel" onClick={exitSelectMode} />
          </HStack>
        </HStack>
      )}

      {totalVisible === 0 ? (
        <EmptyState
          title={
            q
              ? 'No matching chats'
              : onHiddenTab
                ? 'No hidden chats'
                : tab === 'groups'
                  ? 'No groups yet'
                  : 'No chats yet'
          }
        />
      ) : (
        <VStack isScrollable padding={2} gap={1} width="100%" style={{ flex: 1, paddingBottom: '76px' }}>
          <List>
            {visibleChats.map((c) => {
              const online = !!state.presence[c.summary.peer.id]?.online;
              const isTyping = (state.typingByChat[c.summary.chatId]?.length ?? 0) > 0;
              const isPinned = pinnedSet.has(c.summary.chatId);
              const isHidden = hiddenSet.has(c.summary.chatId);
              const unread = state.unreadCounts[c.summary.chatId] ?? 0;
              const isChecked = selectedSet.has(c.summary.chatId);
              return (
                <ListItem
                  key={c.summary.chatId}
                  itemKey={c.summary.chatId}
                  label={c.summary.peer.username}
                  description={previewLine(c, isTyping)}
                  startContent={
                    selectMode ? (
                      <HStack gap={2} align="center">
                        <div onClick={(e) => e.stopPropagation()} style={{ display: 'inline-flex' }}>
                          <CheckboxInput
                            label={'Select ' + c.summary.peer.username}
                            isLabelHidden
                            size="sm"
                            value={isChecked}
                            onChange={() => toggleSelected(c.summary.chatId)}
                          />
                        </div>
                        <Avatar
                          name={c.summary.peer.username}
                          size="md"
                          status={online ? <AvatarStatusDot variant="success" label="Online" /> : undefined}
                        />
                      </HStack>
                    ) : (
                    <Avatar
                      name={c.summary.peer.username}
                      size="md"
                      status={online ? <AvatarStatusDot variant="success" label="Online" /> : undefined}
                    />
                    )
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
                              className="cc-unread-badge"
                              style={{
                                minWidth: '18px',
                                height: '18px',
                                padding: '0 5px',
                                borderRadius: '999px',
                                background: 'var(--color-accent)',
                                color: 'var(--color-on-accent)',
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
                      {!selectMode && (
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
                              label: isHidden ? 'Unhide chat' : 'Hide chat',
                              onClick: () => toggleHiddenWithHint(c.summary.chatId),
                            },
                            {
                              label: 'Block user',
                              onClick: () => void controller.blockUser({ userId: c.summary.peer.id }),
                            },
                          ]}
                        />
                      </div>
                      )}
                    </HStack>
                  }
                  isSelected={selectMode ? isChecked : activeChatId === c.summary.chatId}
                  onClick={() => (selectMode ? toggleSelected(c.summary.chatId) : navigate(`/chat/${c.summary.chatId}`))}
                />
              );
            })}

            {visibleGroups.map((g) => {
              const typingNames = (state.typingByChat[g.summary.groupId] ?? []).map((t) => t.username);
              const isPinned = pinnedSet.has(g.summary.groupId);
              const isHidden = hiddenSet.has(g.summary.groupId);
              const unread = state.unreadCounts[g.summary.groupId] ?? 0;
              const isChecked = selectedSet.has(g.summary.groupId);
              return (
                <ListItem
                  key={g.summary.groupId}
                  itemKey={g.summary.groupId}
                  label={g.summary.name}
                  description={groupPreviewLine(g, typingNames)}
                  startContent={
                    selectMode ? (
                      <HStack gap={2} align="center">
                        <div onClick={(e) => e.stopPropagation()} style={{ display: 'inline-flex' }}>
                          <CheckboxInput
                            label={'Select ' + g.summary.name}
                            isLabelHidden
                            size="sm"
                            value={isChecked}
                            onChange={() => toggleSelected(g.summary.groupId)}
                          />
                        </div>
                        <Avatar name={g.summary.name} size="md" />
                      </HStack>
                    ) : (
                      <Avatar name={g.summary.name} size="md" />
                    )
                  }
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
                              className="cc-unread-badge"
                              style={{
                                minWidth: '18px',
                                height: '18px',
                                padding: '0 5px',
                                borderRadius: '999px',
                                background: 'var(--color-accent)',
                                color: 'var(--color-on-accent)',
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
                      {!selectMode && (
                      <div onClick={(e) => e.stopPropagation()}>
                        <MoreMenu
                          label={`Options for ${g.summary.name}`}
                          alignment="end"
                          items={[
                            {
                              label: isPinned ? 'Unpin group' : 'Pin group',
                              onClick: () => controller.togglePinChat(g.summary.groupId),
                            },
                            {
                              label: isHidden ? 'Unhide chat' : 'Hide chat',
                              onClick: () => toggleHiddenWithHint(g.summary.groupId),
                            },
                          ]}
                        />
                      </div>
                      )}
                    </HStack>
                  }
                  isSelected={selectMode ? isChecked : activeGroupId === g.summary.groupId}
                  onClick={() =>
                    selectMode ? toggleSelected(g.summary.groupId) : navigate(`/group/${g.summary.groupId}`)
                  }
                />
              );
            })}
          </List>
        </VStack>
      )}

      {/* Floating New Chat button */}
      {!selectMode && (
      <button
        type="button"
        aria-label="New chat"
        className="cc-fab"
        title="New chat"
        onClick={() => setAddOpen(true)}
        style={{
          position: 'absolute',
          right: '16px',
          bottom: '18px',
          width: '48px',
          height: '48px',
          borderRadius: '50%',
          border: "1px solid var(--color-border)",
          background: 'var(--color-accent)',
          color: 'var(--color-on-accent)',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          cursor: 'pointer',
          boxShadow: '0 4px 12px rgba(0, 0, 0, 0.14)',
        }}
      >
        <PlusIcon width={20} height={20} />
      </button>
      )}

      <AddContactDialog isOpen={addOpen} onClose={() => setAddOpen(false)} />
      <CreateGroupDialog isOpen={groupOpen} onClose={() => setGroupOpen(false)} />
      <ProfileDialog isOpen={accountOpen} initialTab={settingsTab} onClose={() => setAccountOpen(false)} />
    </VStack>
  );
}
