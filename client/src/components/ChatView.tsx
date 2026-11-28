import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Avatar, AvatarStatusDot } from '@astryxdesign/core/Avatar';
import { Button } from '@astryxdesign/core/Button';
import { ChatSystemMessage } from '@astryxdesign/core/Chat';
import { Heading } from '@astryxdesign/core/Heading';
import { IconButton } from '@astryxdesign/core/IconButton';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Text } from '@astryxdesign/core/Text';
import { controller, useAppState, useChat } from '../state/app.tsx';
import { PhoneIcon, ShieldIcon, VideoIcon } from './Icons.tsx';
import { ConversationComposer } from './ConversationComposer.tsx';
import { ConversationPane, ConversationTranscript } from './ConversationPane.tsx';
import { ReplyMessage, useReplyDraft } from './ReplyMessage.tsx';
import { MediaAttachment } from './MediaAttachment.tsx';
import { VerifyDialog } from './VerifyDialog.tsx';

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
  const chat = useChat(chatId);
  const state = useAppState();
  const navigate = useNavigate();
  const [verifyOpen, setVerifyOpen] = useState(false);
  const { composerRef, reply, cancelReply, selectReply } = useReplyDraft();

  const verified = chat?.verification === 'verified';
  const messages = useMemo(() => chat?.messages ?? [], [chat?.messages]);
  const messagesById = useMemo(() => new Map(messages.map((message) => [message.messageId, message])), [messages]);

  useEffect(() => {
    return () => {
      controller.setActiveChat(null);
    };
  }, [chatId]);

  if (!chat) {
    return (
      <VStack width="100%" height="100dvh" padding={6} hAlign="center" align="center">
        <Spinner label="Loading conversation…" />
      </VStack>
    );
  }

  const peerPresence = state.presence[chat.summary.peer.id];
  const isOnline = !!peerPresence?.online;
  const isTyping = (state.typingByChat[chatId]?.length ?? 0) > 0;
  const subtitle = presenceSubtitle(isOnline, peerPresence?.lastSeenAt ?? null, isTyping);

  return (
    <ConversationPane isMobile={isMobile}>
      <HStack
        padding={3}
        gap={3}
        align="center"
        width="100%"
        style={{ flexShrink: 0, borderBlockEnd: '1px solid var(--color-border)' }}
      >
        {isMobile && <Button variant="ghost" size="sm" label="← Back" onClick={() => navigate('/')} />}
        <Avatar
          name={chat.summary.peer.username}
          size="md"
          status={isOnline ? <AvatarStatusDot variant="success" label="Online" /> : undefined}
        />
        <VStack gap={0} hAlign="start" style={{ flex: 1, minWidth: 0 }}>
          <Text type="large">{chat.summary.peer.username}</Text>
          <Text type="supporting" size="sm">
            {subtitle}
          </Text>
        </VStack>

        <HStack gap={1} align="center">
          {verified && (
            <>
              <IconButton
                label="Voice call"
                variant="ghost"
                icon={<PhoneIcon />}
                isDisabled={state.call.phase !== 'idle'}
                onClick={() => void controller.startCall(chatId, 'voice')}
              />
              <IconButton
                label="Video call"
                variant="ghost"
                icon={<VideoIcon />}
                isDisabled={state.call.phase !== 'idle'}
                onClick={() => void controller.startCall(chatId, 'video')}
              />
            </>
          )}
          <IconButton
            label="Safety code"
            variant="ghost"
            icon={<ShieldIcon />}
            onClick={() => setVerifyOpen(true)}
          />
        </HStack>
      </HStack>

      <VStack width="100%" gap={0} style={{ flex: 1, minHeight: 0 }}>
        {verified ? (
          <ConversationTranscript
            latest={messages.at(-1)}
            composer={
              <ConversationComposer
                composerRef={composerRef}
                reply={reply}
                onCancelReply={cancelReply}
                peerName={chat.summary.peer.username}
                onTyping={() => controller.notifyTyping(chatId)}
                onSend={(value, replyToId, file, viewOnce, durationSeconds) => file
                  ? controller.sendMedia(chatId, file, value, replyToId, viewOnce, durationSeconds)
                  : controller.send(chatId, value, replyToId)}
              />
            }
          >
            {!chat.messagesLoaded && <ChatSystemMessage>Loading…</ChatSystemMessage>}
            {chat.messagesLoaded && messages.length === 0 && (
              <ChatSystemMessage>End-to-end encrypted</ChatSystemMessage>
            )}
            {messages.map((message) => (
              <ReplyMessage
                key={message.messageId}
                message={message}
                quoted={message.payload?.replyToId ? messagesById.get(message.payload.replyToId) : undefined}
                onReply={selectReply}
                peerName={chat.summary.peer.username}
                metadata={message.direction === 'out' && message.sendState === 'failed' && (
                  <Button
                    variant="ghost"
                    size="sm"
                    label="Retry"
                    onClick={() => void controller.retrySend(chatId, message.messageId)}
                  />
                )}
              >
                {message.payload?.kind === 'media' ? (
                  <MediaAttachment
                    payload={message.payload}
                    isOutgoing={message.direction === 'out'}
                    senderName={message.direction === 'out' ? state.user?.username ?? 'You' : chat.summary.peer.username}
                  />
                ) : (
                  message.plaintext ?? 'Message could not be decrypted'
                )}
              </ReplyMessage>
            ))}
          </ConversationTranscript>
        ) : (
          <VStack padding={6} gap={3} width="100%" height="100%" hAlign="center" align="center" style={{ flex: 1 }}>
            <ShieldIcon />
            <Heading level={3}>
              {chat.verification === 'key_changed' ? 'Security code changed' : chat.summary.peer.username}
            </Heading>
            <Button
              variant="primary"
              label={chat.verification === 'key_changed' ? 'Verify again' : 'Verify safety code'}
              onClick={() => setVerifyOpen(true)}
            />
          </VStack>
        )}
      </VStack>

      <VerifyDialog chatId={chatId} isOpen={verifyOpen} onOpenChange={setVerifyOpen} />
    </ConversationPane>
  );
}
