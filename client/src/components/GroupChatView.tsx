import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Avatar } from '@astryxdesign/core/Avatar';
import { Button } from '@astryxdesign/core/Button';
import { ChatSystemMessage } from '@astryxdesign/core/Chat';
import { IconButton } from '@astryxdesign/core/IconButton';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Text } from '@astryxdesign/core/Text';
import { controller, useAppState, useGroup } from '../state/app.tsx';
import { UsersIcon } from './Icons.tsx';
import { ConversationComposer } from './ConversationComposer.tsx';
import { ConversationPane, ConversationTranscript } from './ConversationPane.tsx';
import { ReplyMessage, useReplyDraft } from './ReplyMessage.tsx';
import { MediaAttachment } from './MediaAttachment.tsx';
import { GroupInfoDialog } from './GroupInfoDialog.tsx';

export function GroupChatView({ groupId, isMobile }: { groupId: string; isMobile: boolean }) {
  const group = useGroup(groupId);
  const state = useAppState();
  const navigate = useNavigate();
  const [infoOpen, setInfoOpen] = useState(false);
  const { composerRef, reply, cancelReply, selectReply } = useReplyDraft();

  const messages = useMemo(() => group?.messages ?? [], [group?.messages]);
  const messagesById = useMemo(() => new Map(messages.map((message) => [message.messageId, message])), [messages]);
  const typingUsers = state.typingByChat[groupId] ?? [];

  if (!group) {
    return (
      <VStack width="100%" height="100dvh" padding={6} hAlign="center" align="center">
        <Spinner label="Loading group…" />
      </VStack>
    );
  }

  const memberNames = group.summary.members.map((m) => m.user.username).join(', ');
  const subtitle =
    typingUsers.length > 0
      ? `${typingUsers.map((t) => t.username).join(', ')} typing…`
      : memberNames;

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
        <Avatar name={group.summary.name} shape="rounded" size="md" onClick={() => setInfoOpen(true)} />
        <VStack gap={0} hAlign="start" style={{ flex: 1, minWidth: 0 }}>
          <Text type="large">{group.summary.name}</Text>
          <Text type="supporting" size="sm" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '100%' }}>
            {subtitle}
          </Text>
        </VStack>
        <IconButton
          label="Group members"
          variant="ghost"
          icon={<UsersIcon />}
          onClick={() => setInfoOpen(true)}
        />
      </HStack>

      <ConversationTranscript
        latest={messages.at(-1)}
        composer={
          <ConversationComposer
            composerRef={composerRef}
            reply={reply}
            onCancelReply={cancelReply}
            onTyping={() => controller.notifyTyping(groupId, true)}
            onSend={(value, replyToId, file, viewOnce, durationSeconds) => file
              ? controller.sendGroupMedia(groupId, file, value, replyToId, viewOnce, durationSeconds)
              : controller.sendGroup(groupId, value, replyToId)}
          />
        }
      >
        {!group.messagesLoaded && <ChatSystemMessage>Loading…</ChatSystemMessage>}
        {group.messagesLoaded && messages.length === 0 && (
          <ChatSystemMessage>End-to-end encrypted</ChatSystemMessage>
        )}
        {messages.map((message) => (
          <ReplyMessage
            key={message.messageId}
            message={message}
            quoted={message.payload?.replyToId ? messagesById.get(message.payload.replyToId) : undefined}
            onReply={selectReply}
            name={message.direction === 'in' ? message.senderUsername : undefined}
          >
            {message.payload?.kind === 'media' ? (
              <MediaAttachment
                payload={message.payload}
                isOutgoing={message.direction === 'out'}
                senderName={message.direction === 'out' ? state.user?.username ?? 'You' : message.senderUsername ?? 'Unknown'}
              />
            ) : (
              message.plaintext ?? 'Message could not be decrypted'
            )}
          </ReplyMessage>
        ))}
      </ConversationTranscript>

      <GroupInfoDialog groupId={groupId} isOpen={infoOpen} onClose={() => setInfoOpen(false)} />
    </ConversationPane>
  );
}
