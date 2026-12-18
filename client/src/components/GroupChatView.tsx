import { MoreMenu } from '@astryxdesign/core/MoreMenu';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Avatar } from '@astryxdesign/core/Avatar';
import { Button } from '@astryxdesign/core/Button';
import { ChatSystemMessage } from '@astryxdesign/core/Chat';
import { Heading } from '@astryxdesign/core/Heading';
import { IconButton } from '@astryxdesign/core/IconButton';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { previewTextForPayload } from '@relayview/shared/payload';
import { controller, useAppState, useGroup } from '../state/app.tsx';
import { getChatThemeSpec } from '../lib/preferences.ts';
import { useChatWallpaper, wallpaperStyle } from '../lib/wallpapers.ts';
import {
  ChevronDownIcon,
  ChevronUpIcon,
  PaletteIcon,
  SearchIcon,
  UsersIcon,
  XIcon,
} from './Icons.tsx';
import { ConversationComposer } from './ConversationComposer.tsx';
import { ConversationPane, ConversationTranscript } from './ConversationPane.tsx';
import { ReplyMessage, useReplyDraft } from './ReplyMessage.tsx';
import { MediaAttachment } from './MediaAttachment.tsx';
import { GroupInfoDialog } from './GroupInfoDialog.tsx';
import { ChatThemeDialog } from './ChatThemeDialog.tsx';

export function GroupChatView({ groupId, isMobile }: { groupId: string; isMobile: boolean }) {
  const navigate = useNavigate();
  const state = useAppState();
  const group = useGroup(groupId);
  const [infoOpen, setInfoOpen] = useState(false);
  const [themeOpen, setThemeOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchIdx, setSearchIdx] = useState(0);
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const { reply, composerRef, cancelReply, selectReply } = useReplyDraft();

  const messagesById = useMemo(
    () => new Map((group?.messages ?? []).map((m) => [m.messageId, m])),
    [group?.messages],
  );

  const searchMatches = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q || !group) return [];
    return group.messages
      .filter((m) => {
        const text = m.payload ? previewTextForPayload(m.payload) : (m.plaintext ?? '');
        return text.toLowerCase().includes(q);
      })
      .map((m) => m.messageId);
  }, [searchQuery, group]);

  useEffect(() => {
    setSearchIdx(0);
  }, [searchQuery]);

  function jumpToMessage(messageId: string) {
    const el = document.querySelector(`[data-message-id="${messageId}"]`);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setHighlightedId(messageId);
    setTimeout(() => {
      setHighlightedId((prev) => (prev === messageId ? null : prev));
    }, 1800);
  }

  useEffect(() => {
    if (searchOpen && searchMatches.length > 0) {
      const target = searchMatches[searchIdx % searchMatches.length];
      if (target) jumpToMessage(target);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchIdx, searchMatches.length, searchOpen]);

  if (!group) return null;

  const typingUsers = (state.typingByChat[groupId] ?? []).map((t) => t.username);
  const subtitle =
    typingUsers.length > 0
      ? `${typingUsers.join(', ')} typing…`
      : `${group.summary.members.length} members`;
  const currentTheme = state.chatThemes[groupId] ?? 'default';
  const wallpaper = useChatWallpaper(groupId);
  const themeStyle =
    wallpaper?.active ? wallpaperStyle(wallpaper.dataUrl) : getChatThemeSpec(currentTheme).style;
  const latest = group.messages[group.messages.length - 1];

  return (
    <ConversationPane isMobile={isMobile}>
      <HStack
        padding={3}
        justify="between"
        align="center"
        width="100%"
        style={{ borderBottom: '1px solid var(--color-border)', flexShrink: 0 }}
      >
        <HStack gap={2} align="center">
          {isMobile && <Button variant="ghost" size="sm" label="Back" onClick={() => navigate('/')} />}
          <Avatar name={group.summary.name} size="sm" />
          <VStack gap={0} hAlign="start">
            <Heading level={3}>{group.summary.name}</Heading>
            <Text type="supporting" size="sm">{subtitle}</Text>
          </VStack>
        </HStack>

        <HStack gap={1} align="center">
          {/* Search, theme and group info live in the ⋯ menu, matching direct chats */}
          <MoreMenu
            label="Group options"
            alignment="end"
            size="sm"
            items={[
              {
                label: searchOpen ? 'Close message search' : 'Search messages',
                icon: <SearchIcon />,
                onClick: () => {
                  setSearchOpen((o) => !o);
                  setSearchQuery('');
                },
              },
              { label: 'Group background theme', icon: <PaletteIcon />, onClick: () => setThemeOpen(true) },
              { label: 'Group info', icon: <UsersIcon />, onClick: () => setInfoOpen(true) },
            ]}
          />
        </HStack>
      </HStack>

      {searchOpen && (
        <HStack
          gap={2}
          paddingInline={3}
          paddingBlock={2}
          align="center"
          width="100%"
          style={{ borderBottom: '1px solid var(--color-border)', flexShrink: 0 }}
        >
          <div style={{ flex: 1 }}>
            <TextInput
              label="Search messages"
              isLabelHidden
              placeholder="Search messages in this group…"
              value={searchQuery}
              onChange={setSearchQuery}
            />
          </div>
          {searchQuery.trim() && (
            <Text type="supporting" size="sm" style={{ whiteSpace: 'nowrap' }}>
              {searchMatches.length === 0
                ? '0 matches'
                : `${(searchIdx % searchMatches.length) + 1} / ${searchMatches.length}`}
            </Text>
          )}
          <IconButton
            variant="ghost"
            size="sm"
            label="Previous match"
            icon={<ChevronUpIcon />}
            isDisabled={searchMatches.length === 0}
            onClick={() => setSearchIdx((i) => (i - 1 + searchMatches.length) % searchMatches.length)}
          />
          <IconButton
            variant="ghost"
            size="sm"
            label="Next match"
            icon={<ChevronDownIcon />}
            isDisabled={searchMatches.length === 0}
            onClick={() => setSearchIdx((i) => (i + 1) % searchMatches.length)}
          />
          <IconButton
            variant="ghost"
            size="sm"
            label="Close search"
            icon={<XIcon />}
            onClick={() => {
              setSearchOpen(false);
              setSearchQuery('');
            }}
          />
        </HStack>
      )}

      <ConversationTranscript
        latest={latest}
        themeStyle={themeStyle}
        composer={
          <ConversationComposer
            composerRef={composerRef}
            reply={reply}
            onCancelReply={cancelReply}
            onTyping={() => controller.notifyTyping(groupId, true)}
            onSend={(text, replyToId, file, viewOnce, durationSeconds) =>
              file
                ? controller.sendGroupMedia(groupId, file, text, replyToId, viewOnce, durationSeconds)
                : controller.sendGroup(groupId, text, replyToId)
            }
          />
        }
      >
        {!group.messagesLoaded ? (
          <HStack justify="center" padding={4}>
            <Spinner label="Decrypting messages…" />
          </HStack>
        ) : group.messages.length === 0 ? (
          <ChatSystemMessage>Group messages are end-to-end encrypted with Sender Keys.</ChatSystemMessage>
        ) : (
          group.messages.map((m) => (
            <ReplyMessage
              key={m.messageId}
              message={m}
              quoted={m.payload?.replyToId ? messagesById.get(m.payload.replyToId) : undefined}
              onReply={selectReply}
              onJumpToMessage={jumpToMessage}
              onEdit={(id, nextText) => controller.editGroupMessage(groupId, id, nextText)}
              onDelete={(id) => controller.deleteGroupMessage(groupId, id)}
              onToggleReaction={(id, emoji) => controller.toggleGroupReaction(groupId, id, emoji)}
              currentUserId={state.user?.id}
              isHighlighted={highlightedId === m.messageId}
              name={m.direction === 'in' ? m.senderUsername : undefined}
            >
              {m.payload?.kind === 'media' ? (
                <MediaAttachment
                  payload={m.payload}
                  isOutgoing={m.direction === 'out'}
                  senderName={m.direction === 'out' ? 'You' : (m.senderUsername ?? 'Member')}
                />
              ) : (
                m.plaintext ?? 'Unable to decrypt message'
              )}
            </ReplyMessage>
          ))
        )}
      </ConversationTranscript>

      <GroupInfoDialog groupId={groupId} isOpen={infoOpen} onClose={() => setInfoOpen(false)} />
      <ChatThemeDialog
        conversationId={groupId}
        isOpen={themeOpen}
        currentTheme={currentTheme}
        onSelect={(t) => controller.setChatTheme(groupId, t)}
        onClose={() => setThemeOpen(false)}
      />
    </ConversationPane>
  );
}
