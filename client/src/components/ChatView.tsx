import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Avatar, AvatarStatusDot } from '@astryxdesign/core/Avatar';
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
import { Heading } from '@astryxdesign/core/Heading';
import { IconButton } from '@astryxdesign/core/IconButton';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Text } from '@astryxdesign/core/Text';
import { Timestamp } from '@astryxdesign/core/Timestamp';
import { useToast } from '@astryxdesign/core/Toast';
import { formatFileSize } from '@relayview/shared/payload';
import { MAX_MEDIA_BYTES } from '@relayview/shared/types';
import { controller, useAppState, useChat, type DisplayMessage } from '../state/app.tsx';
import { CloseIcon, PaperclipIcon, PhoneIcon, ShieldIcon, VideoIcon } from './Icons.tsx';
import { MediaAttachment } from './MediaAttachment.tsx';
import { VerifyDialog } from './VerifyDialog.tsx';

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
    case 'expired':
    case 'failed':
      return 'error';
    default:
      return 'sending';
  }
}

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
  const showToast = useToast();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [verifyOpen, setVerifyOpen] = useState(false);
  const [composerValue, setComposerValue] = useState('');
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [pendingPreviewUrl, setPendingPreviewUrl] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);

  const verified = chat?.verification === 'verified';
  const messages = useMemo(() => chat?.messages ?? [], [chat?.messages]);

  useEffect(() => {
    if (!pendingFile || !pendingFile.type.startsWith('image/')) {
      setPendingPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(pendingFile);
    setPendingPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [pendingFile]);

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
      const res = await controller.sendMedia(chatId, file, value);
      setUploading(false);
      if (!res.ok) showToast({ body: 'Could not send attachment.' });
      return;
    }
    if (!value.trim()) return;
    setComposerValue('');
    await controller.send(chatId, value);
  }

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
        {verified ? (
          <ChatLayout
            composer={
              <ChatComposer
                value={composerValue}
                onChange={(v) => {
                  setComposerValue(v);
                  if (v.trim()) controller.notifyTyping(chatId, false);
                }}
                onSubmit={(v) => void onSubmit(v)}
                placeholder={pendingFile ? 'Add a caption…' : 'Message'}
                isDisabled={!verified || uploading}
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
              {!chat.messagesLoaded && <ChatSystemMessage>Loading…</ChatSystemMessage>}
              {chat.messagesLoaded && messages.length === 0 && (
                <ChatSystemMessage>End-to-end encrypted</ChatSystemMessage>
              )}
              {messages.map((m) => (
                <ChatMessage key={m.messageId} sender={m.direction === 'out' ? 'user' : 'assistant'}>
                  <ChatMessageBubble
                    metadata={
                      <HStack gap={2} align="center">
                        <ChatMessageMetadata
                          timestamp={<Timestamp value={new Date(m.clientSentAt).toISOString()} />}
                          status={tickFor(m)}
                        />
                        {m.direction === 'out' && m.sendState === 'failed' && (
                          <Button
                            variant="ghost"
                            size="sm"
                            label="Retry"
                            onClick={() => void controller.retrySend(chatId, m.messageId)}
                          />
                        )}
                      </HStack>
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
    </VStack>
  );
}
