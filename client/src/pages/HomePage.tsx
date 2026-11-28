import { useEffect } from 'react';
import { Navigate, useParams } from 'react-router-dom';
import { Center } from '@astryxdesign/core/Center';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { useMediaQuery } from '@astryxdesign/core/hooks';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Spinner } from '@astryxdesign/core/Spinner';
import { useAppState, controller } from '../state/app.tsx';
import { ContactSidebar } from '../components/ContactSidebar.tsx';
import { ChatView } from '../components/ChatView.tsx';
import { GroupChatView } from '../components/GroupChatView.tsx';
import { InviteButton } from '../components/InviteButton.tsx';

/**
 * Responsive master-detail shell:
 *  - desktop: sidebar + active direct or group chat side by side
 *  - mobile: either the conversation list OR the active conversation
 */
export function HomePage() {
  const { chatId, groupId } = useParams<{ chatId?: string; groupId?: string }>();
  const state = useAppState();
  const isMobile = useMediaQuery('(max-width: 768px)');

  const chat = chatId ? state.chats.find((c) => c.summary.chatId === chatId) : undefined;
  const group = groupId ? state.groups.find((g) => g.summary.groupId === groupId) : undefined;

  useEffect(() => {
    if (chatId && chat) void controller.openChat(chatId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatId, chat?.summary.chatId]);

  useEffect(() => {
    if (groupId && group) void controller.openGroup(groupId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupId, group?.summary.groupId]);

  if (chatId && !chat && state.chatsLoaded) {
    return <Navigate to="/" replace />;
  }
  if (groupId && !group && state.chatsLoaded) {
    return <Navigate to="/" replace />;
  }

  if (isMobile) {
    if (chatId && chat) return <ChatView key={chatId} chatId={chatId} isMobile />;
    if (groupId && group) return <GroupChatView key={groupId} groupId={groupId} isMobile />;
    return <ContactSidebar isMobile />;
  }

  const hasAny = state.chats.length > 0 || state.groups.length > 0;

  return (
    <HStack height="100dvh" gap={0} wrap="nowrap">
      <ContactSidebar />
      {chatId && chat ? (
        <ChatView key={chatId} chatId={chatId} isMobile={false} />
      ) : groupId && group ? (
        <GroupChatView key={groupId} groupId={groupId} isMobile={false} />
      ) : (chatId && !chat) || (groupId && !group) ? (
        <Center width="100%" height="100%" style={{ flex: 1 }}>
          <Spinner label="Loading conversation…" />
        </Center>
      ) : !hasAny ? (
        <VStack width="100%" height="100%" hAlign="center" align="center" padding={6} gap={4} style={{ flex: 1 }}>
          <VStack gap={4} maxWidth={420} hAlign="center">
            <EmptyState title="CipherChat" />
            <InviteButton label="New invite" />
          </VStack>
        </VStack>
      ) : (
        <VStack width="100%" height="100%" hAlign="center" align="center" style={{ flex: 1 }}>
          <EmptyState title="Select a chat" />
        </VStack>
      )}
    </HStack>
  );
}
