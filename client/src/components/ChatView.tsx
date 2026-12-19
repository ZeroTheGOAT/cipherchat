import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Avatar, AvatarStatusDot } from '@astryxdesign/core/Avatar';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { ChatSystemMessage } from '@astryxdesign/core/Chat';
import { Heading } from '@astryxdesign/core/Heading';
import { IconButton } from '@astryxdesign/core/IconButton';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { MoreMenu } from '@astryxdesign/core/MoreMenu';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { previewTextForPayload } from '@relayview/shared/payload';
import { controller, useAppState, useChat } from '../state/app.tsx';
import { getChatThemeSpec } from '../lib/preferences.ts';
import { buildTimeline } from '../lib/timeline.ts';
import { useChatWallpaper, wallpaperStyle } from '../lib/wallpapers.ts';
import {
  ChevronDownIcon,
  ChevronUpIcon,
  PaletteIcon,
  PhoneIcon,
  SearchIcon,
  ShieldIcon,
  VideoIcon,
  XIcon,
} from './Icons.tsx';
import { ConversationComposer } from './ConversationComposer.tsx';
import { ConversationPane, ConversationTranscript } from './ConversationPane.tsx';
import { ReplyMessage, useReplyDraft } from './ReplyMessage.tsx';
import { MediaAttachment } from './MediaAttachment.tsx';
import { VerifyDialog } from './VerifyDialog.tsx';
import { ContextLockedCard } from './ContextLockedCard.tsx';
import { TimeLockCard } from './TimeLockCard.tsx';
import { CallHistoryCard } from './CallHistoryCard.tsx';
import { TimeLockComposerDialog } from './TimeLockComposerDialog.tsx';
import { ContextLockComposerDialog } from './ContextLockComposerDialog.tsx';
import { ChatThemeDialog } from './ChatThemeDialog.tsx';

function presenceSubtitle(online: boolean, lastSeenAt: string | null, isTyping: boolean): string {
  if (isTyping) return 'typing…';
  if (online) return 'Online';
  if (lastSeenAt) {
    const t = new Date(lastSeenAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    return `Last seen at ${t}`;
  }
  return 'Offline';
}

export function ChatView({ chatId, isMobile }: { chatId: string; isMobile: boolean }) {
  const navigate = useNavigate();
  const state = useAppState();
  const chat = useChat(chatId);
  const [verifyOpen, setVerifyOpen] = useState(false);
  const [themeOpen, setThemeOpen] = useState(false);
  const [timeLockOpen, setTimeLockOpen] = useState(false);
  const [contextLockOpen, setContextLockOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchIdx, setSearchIdx] = useState(0);
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const { reply, composerRef, cancelReply, selectReply } = useReplyDraft();

  const messagesById = useMemo(
    () => new Map((chat?.messages ?? []).map((m) => [m.messageId, m])),
    [chat?.messages],
  );

  const searchMatches = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q || !chat) return [];
    return chat.messages
      .filter((m) => {
        const text = m.payload ? previewTextForPayload(m.payload) : (m.plaintext ?? '');
        return text.toLowerCase().includes(q);
      })
      .map((m) => m.messageId);
  }, [searchQuery, chat]);

  useEffect(() => {
    setSearchIdx(0);
  }, [searchQuery]);

  useEffect(() => {
    controller.setActiveChat(chatId);
    return () => controller.setActiveChat(null);
  }, [chatId]);

  function jumpToMessage(messageId: string) {
    const el = document.querySelector(`[data-message-id="${messageId}"]`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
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

  if (!chat) return null;

  const peer = chat.summary.peer;
  const isVerified = chat.verification === 'verified';
  const presence = state.presence[peer.id];
  const online = !!presence?.online;
  const isTyping = (state.typingByChat[chatId]?.length ?? 0) > 0;
  const isPinned = state.pinnedChats.includes(chatId);
  const currentTheme = state.chatThemes[chatId] ?? 'default';
  const wallpaper = useChatWallpaper(chatId);
  const themeStyle =
    wallpaper?.active ? wallpaperStyle(wallpaper.dataUrl) : getChatThemeSpec(currentTheme).style;
  const timeLocks = state.timeLocksByChat[chatId] ?? [];
  const callHistory = state.callHistoryByChat[chatId] ?? [];
  const chatAlerts = state.timeLockAlerts.filter((a) => a.chatId === chatId);
  // Regular messages, time-locked messages, and call history cards share one chronological timeline.
  const timeline = buildTimeline(chat.messages, timeLocks, callHistory);
  const newest = timeline[timeline.length - 1];
  const latest = newest
    ? {
        messageId: newest.id,
        direction:
          newest.kind === 'message'
            ? newest.message.direction
            : newest.kind === 'timelock'
              ? newest.record.senderId === state.user?.id
                ? ('out' as const)
                : ('in' as const)
              : newest.record.callerId === state.user?.id
                ? ('out' as const)
                : ('in' as const),
      }
    : undefined;

  return (
    <ConversationPane isMobile={isMobile}>
      {/* Header */}
      <HStack
        padding={3}
        justify="between"
        align="center"
        width="100%"
        style={{ borderBottom: '1px solid var(--color-border)', flexShrink: 0 }}
      >
        <HStack gap={2} align="center">
          {isMobile && (
            <Button variant="ghost" size="sm" label="Back" onClick={() => navigate('/')} />
          )}
          <Avatar
            name={peer.username}
            size="sm"
            status={online ? <AvatarStatusDot variant="success" label="Online" /> : undefined}
          />
          <VStack gap={0} hAlign="start">
            <Heading level={3}>{peer.username}</Heading>
            <Text type="supporting" size="sm">
              {presenceSubtitle(online, presence?.lastSeenAt ?? null, isTyping)}
            </Text>
          </VStack>
        </HStack>

        <HStack gap={1} align="center">
          {/* Call and video call stay visible; search, theme and security live in the ⋯ menu */}
          {isVerified && (
            <>
              <IconButton
                variant="ghost"
                size="sm"
                label="Voice call"
                icon={<PhoneIcon />}
                isDisabled={state.call.phase !== 'idle'}
                onClick={() => void controller.startCall(chatId, 'voice')}
              />
              <IconButton
                variant="ghost"
                size="sm"
                label="Video call"
                icon={<VideoIcon />}
                isDisabled={state.call.phase !== 'idle'}
                onClick={() => void controller.startCall(chatId, 'video')}
              />
            </>
          )}
          <MoreMenu
            label="Chat options"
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
              { label: 'Chat background theme', icon: <PaletteIcon />, onClick: () => setThemeOpen(true) },
              {
                label: isVerified ? 'Security & verification' : 'Verify contact',
                icon: <ShieldIcon />,
                onClick: () => setVerifyOpen(true),
              },
              { type: 'divider' },
              { label: isPinned ? 'Unpin chat' : 'Pin chat', onClick: () => controller.togglePinChat(chatId) },
              {
                label: 'Block contact',
                variant: 'destructive',
                onClick: () => void controller.blockUser({ userId: peer.id }),
              },
            ]}
          />
        </HStack>
      </HStack>

      {/* In-chat message search bar */}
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
              placeholder="Search messages in this chat…"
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

      {/* Real-time Time-Lock verification alerts */}
      {chatAlerts.length > 0 && (
        <VStack gap={1} paddingInline={3} paddingBlock={2} width="100%" style={{ flexShrink: 0 }}>
          {chatAlerts.map((a) => (
            <HStack key={a.id} gap={2} align="center" width="100%">
              <div style={{ flex: 1 }}>
                <Banner status="info" title={a.text} />
              </div>
              <IconButton
                variant="ghost"
                size="sm"
                label="Dismiss alert"
                icon={<XIcon />}
                onClick={() => controller.dismissTimeLockAlert(a.id)}
              />
            </HStack>
          ))}
        </VStack>
      )}

      {/* Messages */}
      <ConversationTranscript
        latest={latest}
        themeStyle={themeStyle}
        composer={
          isVerified ? (
            <ConversationComposer
              composerRef={composerRef}
              reply={reply}
              onCancelReply={cancelReply}
              peerName={peer.username}
              onTyping={() => controller.notifyTyping(chatId, false)}
              onOpenTimeLock={() => setTimeLockOpen(true)}
              onOpenContextLock={() => setContextLockOpen(true)}
              onSend={(text, replyToId, file, viewOnce, durationSeconds, sensitive) =>
                file
                  ? controller.sendMedia(chatId, file, text, replyToId, viewOnce, durationSeconds, sensitive)
                  : controller.send(chatId, text, replyToId, sensitive)
              }
            />
          ) : (
            <VStack padding={3} width="100%" align="center" style={{ borderTop: '1px solid var(--color-border)' }}>
              <Button variant="primary" label="Verify contact to start messaging" onClick={() => setVerifyOpen(true)} />
            </VStack>
          )
        }
      >
        {!chat.messagesLoaded ? (
          <HStack justify="center" padding={4}>
            <Spinner label="Decrypting messages…" />
          </HStack>
        ) : chat.messages.length === 0 && timeLocks.length === 0 && callHistory.length === 0 ? (
          <ChatSystemMessage>
            {isVerified ? 'Messages are end-to-end encrypted.' : 'Verify this contact to start messaging.'}
          </ChatSystemMessage>
        ) : (
          <>
            {timeline.map((entry) => {
              if (entry.kind === 'call') {
                return (
                  <CallHistoryCard
                    key={entry.id}
                    record={entry.record}
                    isOutgoing={entry.record.callerId === state.user?.id}
                    disabled={!isVerified || state.call.phase !== 'idle'}
                    onCallBack={(kind) => void controller.startCall(chatId, kind)}
                  />
                );
              }
              if (entry.kind === 'timelock') {
                return (
                  <TimeLockCard
                    key={entry.id}
                    record={entry.record}
                    isOutgoing={entry.record.senderId === state.user?.id}
                  />
                );
              }
              const m = entry.message;
              return (
                <ReplyMessage
                  key={m.messageId}
                  message={m}
                  quoted={m.payload?.replyToId ? messagesById.get(m.payload.replyToId) : undefined}
                  onReply={selectReply}
                  onJumpToMessage={jumpToMessage}
                  onEdit={(id, nextText) => controller.editMessage(chatId, id, nextText)}
                  onDelete={(id) => controller.deleteMessage(chatId, id)}
                  onToggleReaction={(id, emoji) => controller.toggleReaction(chatId, id, emoji)}
                  currentUserId={state.user?.id}
                  isHighlighted={highlightedId === m.messageId}
                  peerName={peer.username}
                  metadata={
                    m.direction === 'out' && m.sendState === 'failed' ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        label="Retry"
                        onClick={() => void controller.retrySend(chatId, m.messageId)}
                      />
                    ) : undefined
                  }
                >
                  {m.payload?.kind === 'media' ? (
                    <MediaAttachment
                      payload={m.payload}
                      isOutgoing={m.direction === 'out'}
                      senderName={m.direction === 'out' ? 'You' : peer.username}
                    />
                  ) : m.payload?.kind === 'context_locked' ? (
                    <ContextLockedCard
                      payload={m.payload}
                      isOutgoing={m.direction === 'out'}
                      senderName={m.direction === 'out' ? 'You' : peer.username}
                    />
                  ) : (
                    m.plaintext ?? 'Unable to decrypt message'
                  )}
                </ReplyMessage>
              );
            })}

          </>
        )}
      </ConversationTranscript>

      <VerifyDialog chatId={chatId} isOpen={verifyOpen} onOpenChange={setVerifyOpen} />
      <ChatThemeDialog
        conversationId={chatId}
        isOpen={themeOpen}
        currentTheme={currentTheme}
        onSelect={(t) => controller.setChatTheme(chatId, t)}
        onClose={() => setThemeOpen(false)}
      />
      <TimeLockComposerDialog
        isOpen={timeLockOpen}
        onClose={() => setTimeLockOpen(false)}
        onSend={(text, unlockIso, expiryIso) => controller.sendTimeLocked(chatId, text, unlockIso, expiryIso)}
      />
      <ContextLockComposerDialog
        isOpen={contextLockOpen}
        onClose={() => setContextLockOpen(false)}
        onSend={(q, a, content) => controller.sendContextLocked(chatId, q, a, content)}
      />
    </ConversationPane>
  );
}
