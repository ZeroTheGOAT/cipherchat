import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Avatar } from '@astryxdesign/core/Avatar';
import { Button } from '@astryxdesign/core/Button';
import {
  ChatComposer,
  ChatLayout,
  ChatMessage,
  ChatMessageBubble,
  ChatMessageList,
  ChatMessageMetadata,
  ChatSystemMessage,
} from '@astryxdesign/core/Chat';
import { IconButton } from '@astryxdesign/core/IconButton';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Text } from '@astryxdesign/core/Text';
import { Timestamp } from '@astryxdesign/core/Timestamp';
import { useToast } from '@astryxdesign/core/Toast';
import { formatFileSize } from '@relayview/shared/payload';
import { MAX_MEDIA_BYTES } from '@relayview/shared/types';
import { controller, useAppState, useGroup, type DisplayMessage } from '../state/app.tsx';
import { CloseIcon, PaperclipIcon, UsersIcon } from './Icons.tsx';
import { MediaAttachment } from './MediaAttachment.tsx';
import { GroupInfoDialog } from './GroupInfoDialog.tsx';

function tickFor(m: DisplayMessage): 'sending' | 'sent' | 'delivered' | 'read' | 'error' | undefined {
  if (m.direction !== 'out') return undefined;
  switch (m.sendState) {
    case 'sending':
      return 'sending';
    case 'queued':
      return 'sent';
    case 'delivered':
      return 'delivered';
    case 'read':
      return 'read';
    case 'failed':
    case 'expired':
      return 'error';
    default:
      return 'delivered';
  }
}

export function GroupChatView({ groupId, isMobile }: { groupId: string; isMobile: boolean }) {
  const group = useGroup(groupId);
  const state = useAppState();
  const navigate = useNavigate();
  const showToast = useToast();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [composerValue, setComposerValue] = useState('');
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [pendingPreviewUrl, setPendingPreviewUrl] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);

  const messages = useMemo(() => group?.messages ?? [], [group?.messages]);
  const typingUsers = state.typingByChat[groupId] ?? [];

  useEffect(() => {
    if (!pendingFile || !pendingFile.type.startsWith('image/')) {
      setPendingPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(pendingFile);
    setPendingPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [pendingFile]);

  if (!group) {
    return (
      <VStack width="100%" height="100dvh" padding={6} hAlign="center" align="center">
        <Spinner label="Loading group…" />
      </VStack>
    );
  }

  function handleFilePick(file: File | null) {
    if (!file) return;
    if (file.size > MAX_MEDIA_BYTES) {
      showToast({ body: `File exceeds ${formatFileSize(MAX_MEDIA_BYTES)} limit.` });
      return;
    }
    setPendingFile(file);
  }

  async function onSubmit(value: string) {
    if (pendingFile) {
      const file = pendingFile;
      setPendingFile(null);
      setComposerValue('');
      setUploading(true);
      const res = await controller.sendGroupMedia(groupId, file, value);
      setUploading(false);
      if (!res.ok) showToast({ body: 'Could not send attachment.' });
      return;
    }
    if (!value.trim()) return;
    setComposerValue('');
    await controller.sendGroup(groupId, value);
  }

  const memberNames = group.summary.members.map((m) => m.user.username).join(', ');
  const subtitle =
    typingUsers.length > 0
      ? `${typingUsers.map((t) => t.username).join(', ')} typing…`
      : memberNames;

  return (
    <VStack width="100%" height="100dvh" gap={0} style={{ flex: 1, minWidth: 0 }}>
      <HStack
        padding={3}
        gap={3}
        align="center"
        width="100%"
        style={{ borderBlockEnd: '1px solid var(--color-border)' }}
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

      <input
        ref={fileInputRef}
        type="file"
        style={{ display: 'none' }}
        onChange={(e) => {
          handleFilePick(e.target.files?.[0] ?? null);
          e.target.value = '';
        }}
      />

      <VStack width="100%" gap={0} style={{ flex: 1, minHeight: 0, position: 'relative' }}>
        <ChatLayout
          composer={
            <ChatComposer
              value={composerValue}
              onChange={(v) => {
                setComposerValue(v);
                if (v.trim()) controller.notifyTyping(groupId, true);
              }}
              onSubmit={(v) => void onSubmit(v)}
              placeholder={pendingFile ? 'Add a caption…' : 'Message'}
              isDisabled={uploading}
              drawer={
                pendingFile ? (
                  <HStack gap={3} align="center" justify="between" padding={2} width="100%">
                    <HStack gap={2} align="center" style={{ minWidth: 0 }}>
                      {pendingPreviewUrl && (
                        <img
                          src={pendingPreviewUrl}
                          alt={pendingFile.name}
                          style={{ width: 40, height: 40, objectFit: 'cover', borderRadius: 'var(--radius-sm, 4px)' }}
                        />
                      )}
                      <VStack gap={0} hAlign="start" style={{ minWidth: 0 }}>
                        <Text size="sm">{pendingFile.name}</Text>
                        <Text type="supporting" size="sm">
                          {formatFileSize(pendingFile.size)}
                        </Text>
                      </VStack>
                    </HStack>
                    <HStack gap={2}>
                      <Button
                        variant="primary"
                        size="sm"
                        label="Send file"
                        isLoading={uploading}
                        onClick={() => void onSubmit(composerValue)}
                      />
                      <IconButton
                        label="Remove attachment"
                        variant="ghost"
                        size="sm"
                        icon={<CloseIcon />}
                        onClick={() => setPendingFile(null)}
                      />
                    </HStack>
                  </HStack>
                ) : undefined
              }
              sendActions={
                <IconButton
                  label="Attach photo, video or file"
                  variant="ghost"
                  size="sm"
                  icon={<PaperclipIcon />}
                  onClick={() => fileInputRef.current?.click()}
                />
              }
            />
          }
        >
          <ChatMessageList>
            {!group.messagesLoaded && <ChatSystemMessage>Loading…</ChatSystemMessage>}
            {group.messagesLoaded && messages.length === 0 && (
              <ChatSystemMessage>End-to-end encrypted</ChatSystemMessage>
            )}
            {messages.map((m) => (
              <ChatMessage key={m.messageId} sender={m.direction === 'out' ? 'user' : 'assistant'}>
                <ChatMessageBubble
                  name={m.direction === 'in' ? m.senderUsername : undefined}
                  metadata={
                    <ChatMessageMetadata
                      timestamp={<Timestamp value={new Date(m.clientSentAt).toISOString()} />}
                      status={tickFor(m)}
                    />
                  }
                >
                  {m.payload?.kind === 'media' ? (
                    <MediaAttachment payload={m.payload} />
                  ) : (
                    m.plaintext ?? 'Message could not be decrypted'
                  )}
                </ChatMessageBubble>
              </ChatMessage>
            ))}
          </ChatMessageList>
        </ChatLayout>
      </VStack>

      <GroupInfoDialog groupId={groupId} isOpen={infoOpen} onClose={() => setInfoOpen(false)} />
    </VStack>
  );
}
