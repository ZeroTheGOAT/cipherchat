import { useRef, useState, type ReactNode } from 'react';
import { ChatMessage, ChatMessageBubble, ChatMessageMetadata } from '@astryxdesign/core/Chat';
import { IconButton } from '@astryxdesign/core/IconButton';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Text } from '@astryxdesign/core/Text';
import { Timestamp } from '@astryxdesign/core/Timestamp';
import { previewTextForPayload } from '@relayview/shared/payload';
import type { DisplayMessage } from '../lib/controller.ts';
import { CloseIcon, ReplyIcon, TicksIcon } from './Icons.tsx';

export function useReplyDraft() {
  const composerRef = useRef<HTMLDivElement>(null);
  const [reply, setReply] = useState<DisplayMessage | null>(null);
  return {
    composerRef,
    reply,
    cancelReply: () => setReply(null),
    selectReply: (message: DisplayMessage) => {
      setReply(message);
      composerRef.current?.querySelector<HTMLElement>('[contenteditable="true"]')?.focus({ preventScroll: true });
    },
  };
}

export function ReplyQuote({ message, peerName }: { message?: DisplayMessage; peerName?: string }) {
  const author = message?.direction === 'out' ? 'You' : message?.senderUsername ?? peerName;
  const preview = message?.payload ? previewTextForPayload(message.payload) : 'Original message unavailable';
  return (
    <VStack
      gap={0}
      width="100%"
      paddingInlineStart={2}
      style={{ borderInlineStart: '2px solid currentColor', minWidth: 0 }}
    >
      {message && author && <Text size="sm" weight="semibold">{author}</Text>}
      <Text size="sm" display="block" maxLines={1}>{preview}</Text>
    </VStack>
  );
}

export function ReplyDraft({ message, peerName, onCancel }: {
  message: DisplayMessage;
  peerName?: string;
  onCancel: () => void;
}) {
  return (
    <HStack align="center" gap={2} padding={2} role="group" aria-label="Replying to message">
      <ReplyQuote message={message} peerName={peerName} />
      <IconButton label="Cancel reply" variant="ghost" size="sm" icon={<CloseIcon />} onClick={onCancel} />
    </HStack>
  );
}

const REPLY_DISTANCE = 52;

function statusLabel(message: DisplayMessage): string {
  switch (message.sendState) {
    case 'read': return 'Read';
    case 'delivered': return 'Delivered';
    case 'failed': return 'Failed to send';
    case 'expired': return 'Expired';
    case 'sending': return 'Sending';
    default: return 'Sent';
  }
}

export function ReplyMessage({ message, quoted, peerName, name, metadata, onReply, children }: {
  message: DisplayMessage;
  quoted?: DisplayMessage;
  peerName?: string;
  name?: string;
  metadata?: ReactNode;
  onReply: (message: DisplayMessage) => void;
  children: ReactNode;
}) {
  const start = useRef<{ id: number; x: number; y: number } | null>(null);
  const [offset, setOffset] = useState(0);
  const [showStatus, setShowStatus] = useState(false);
  const outgoing = message.direction === 'out';
  const status = statusLabel(message);
  const isRead = message.sendState === 'read';
  const isPending = message.sendState === 'sending';
  const isError = message.sendState === 'failed' || message.sendState === 'expired';

  function resetSwipe() {
    start.current = null;
    setOffset(0);
  }

  return (
    <ChatMessage sender={outgoing ? 'user' : 'assistant'}>
      <ChatMessageBubble
        name={name}
        metadata={
          <HStack gap={2} align="center">
            {outgoing ? (
              <>
                {showStatus && (
                  <HStack gap={1} align="center" role="status" aria-label="Message status">
                    <Text type="supporting" size="sm">{status}</Text>
                    {isRead && message.readAt && <Timestamp value={message.readAt} format="relative" isLive hasTooltip={false} />}
                  </HStack>
                )}
                {isPending || isError ? (
                  <ChatMessageMetadata status={isPending ? 'sending' : 'error'} />
                ) : (
                  <IconButton
                    label={status}
                    aria-expanded={showStatus}
                    variant="ghost"
                    size="sm"
                    icon={<TicksIcon isRead={isRead} style={{ color: isRead ? 'var(--color-text-accent)' : undefined }} />}
                    onClick={() => setShowStatus((shown) => !shown)}
                  />
                )}
                {metadata}
              </>
            ) : (
              <ChatMessageMetadata timestamp={<Timestamp value={message.clientSentAt} format="time" hasTooltip={false} />} />
            )}
            <IconButton label="Reply" variant="ghost" size="sm" icon={<ReplyIcon />} onClick={() => onReply(message)} />
          </HStack>
        }
        style={{ touchAction: 'pan-y pinch-zoom', transform: offset ? `translateX(${offset}px)` : undefined }}
        onPointerDown={(event) => {
          if (!event.isPrimary || event.pointerType === 'mouse') return;
          if (event.target instanceof Element && event.target.closest('button, a, audio, video')) return;
          start.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
        }}
        onPointerMove={(event) => {
          const origin = start.current;
          if (!origin || origin.id !== event.pointerId) return;
          const dx = event.clientX - origin.x;
          const dy = Math.abs(event.clientY - origin.y);
          const horizontal = Math.abs(dx) > 8 && Math.abs(dx) > dy * 1.5;
          setOffset(horizontal && (dx > 0 || outgoing) ? Math.max(-28, Math.min(dx / 2, 28)) : 0);
        }}
        onPointerUp={(event) => {
          const origin = start.current;
          if (!origin || origin.id !== event.pointerId) return;
          const dx = event.clientX - origin.x;
          const dy = Math.abs(event.clientY - origin.y);
          resetSwipe();
          if (dx >= REPLY_DISTANCE && dx > dy * 1.5) onReply(message);
          if (outgoing && dx <= -REPLY_DISTANCE && -dx > dy * 1.5) setShowStatus((shown) => !shown);
        }}
        onPointerCancel={resetSwipe}
        onLostPointerCapture={resetSwipe}
      >
        {message.payload?.replyToId ? (
          <VStack gap={2}>
            <ReplyQuote message={quoted} peerName={peerName} />
            {children}
          </VStack>
        ) : children}
      </ChatMessageBubble>
    </ChatMessage>
  );
}
