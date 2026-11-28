import { useRef, useState, type ReactNode } from 'react';
import { ChatMessage, ChatMessageBubble } from '@astryxdesign/core/Chat';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Text } from '@astryxdesign/core/Text';
import { Timestamp } from '@astryxdesign/core/Timestamp';
import { mediaCategory, previewTextForPayload } from '@relayview/shared/payload';
import type { DisplayMessage } from '../lib/controller.ts';
import { CloseIcon } from './Icons.tsx';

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
      paddingBlock={1}
      paddingInline={2}
      style={{
        background: 'var(--color-background-muted)',
        borderInlineStart: 'var(--spacing-0-5) solid var(--color-text-accent)',
        borderRadius: 'var(--radius-inner)',
        minWidth: 0,
      }}
    >
      {message && author && <Text size="sm" weight="semibold">{author}</Text>}
      <Text type="supporting" size="sm" display="block" maxLines={1}>{preview}</Text>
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
  const completedSwipe = useRef(false);
  const [offset, setOffset] = useState(0);
  const [showStatus, setShowStatus] = useState(false);
  const outgoing = message.direction === 'out';
  const status = statusLabel(message);
  const isRead = message.sendState === 'read';
  const isPending = message.sendState === 'sending';
  const isError = message.sendState === 'failed' || message.sendState === 'expired';
  const media = message.payload?.kind === 'media' ? message.payload : undefined;
  const category = media && mediaCategory(media.mimeType);
  const isMedia = !!media;
  const isInlineVisual = !!media && !media.viewOnce && (category === 'image' || category === 'video');
  const isInlineAudio = category === 'audio' && !media?.viewOnce;
  const hasInlineTime = !!media?.viewOnce && !media.caption;
  const hasQuote = !!message.payload?.replyToId;
  const isRevealingStatus = outgoing && offset < 0;
  const statusWidth = showStatus ? 'min(38%, 9rem)' : isRevealingStatus ? `min(38%, 9rem, ${-offset}px)` : undefined;

  const messageTime = (
    <HStack
      as="span"
      gap={1}
      align="center"
      style={{
        display: 'inline-flex',
        whiteSpace: 'nowrap',
        float: isMedia ? undefined : 'inline-end',
        marginBlockStart: isMedia ? undefined : 'var(--spacing-0-5)',
        marginInlineStart: isMedia ? 0 : 'var(--spacing-2)',
        unicodeBidi: 'isolate',
      }}
    >
      <Timestamp value={message.clientSentAt} format="time" size="xsm" hasTooltip={false} />
      {outgoing && (isPending || isError ? (
        <Icon icon={isPending ? 'clock' : 'error'} size="sm" color={isError ? 'error' : 'secondary'} label={status} />
      ) : (
        <IconButton
          label={status}
          aria-expanded={showStatus}
          variant="ghost"
          size="sm"
          style={{ width: 'var(--spacing-5)', height: 'var(--spacing-5)', minWidth: 0, minHeight: 0, padding: 0 }}
          icon={(
            <Icon
              icon={isRead || message.sendState === 'delivered' ? 'checkDouble' : 'check'}
              size="sm"
              color={isRead ? 'accent' : 'secondary'}
            />
          )}
          onClick={() => setShowStatus((shown) => !shown)}
        />
      ))}
    </HStack>
  );

  function resetSwipe() {
    start.current = null;
    setOffset(0);
  }

  return (
    <ChatMessage
      sender={outgoing ? 'user' : 'assistant'}
      tabIndex={0}
      aria-keyshortcuts="Shift+Enter"
      style={{ position: 'relative', paddingRight: statusWidth }}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget || event.key !== 'Enter' || !event.shiftKey) return;
        event.preventDefault();
        onReply(message);
      }}
    >
      <ChatMessageBubble
        variant={isInlineVisual ? 'ghost' : 'filled'}
        width={isInlineVisual ? '19rem' : isInlineAudio ? '17.5rem' : undefined}
        name={name}
        metadata={metadata}
        style={{
          touchAction: 'pan-y pinch-zoom',
          maxWidth: statusWidth ? 'min(100%, 32rem)' : 'min(86%, 32rem)',
          paddingBlock: isInlineVisual ? 0 : 'var(--spacing-2)',
          paddingInline: isInlineVisual ? 0 : 'var(--spacing-3)',
          gap: 'var(--spacing-1)',
          borderRadius: 'var(--radius-chat)',
          borderStartEndRadius: outgoing ? 'var(--radius-inner)' : undefined,
          borderStartStartRadius: outgoing ? undefined : 'var(--radius-inner)',
          transform: offset > 0 ? `translateX(${offset}px)` : undefined,
        }}
        onPointerDown={(event) => {
          completedSwipe.current = false;
          if (!event.isPrimary || event.pointerType === 'mouse') return;
          if (event.target instanceof Element && event.target.closest('button:not([data-media-preview]), a, audio, video, [data-audio-progress]')) return;
          start.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
        }}
        onPointerMove={(event) => {
          const origin = start.current;
          if (!origin || origin.id !== event.pointerId) return;
          const dx = event.clientX - origin.x;
          const dy = Math.abs(event.clientY - origin.y);
          const horizontal = Math.abs(dx) > 8 && Math.abs(dx) > dy * 1.5;
          if (!horizontal) {
            setOffset(0);
            return;
          }
          setOffset(outgoing && dx < 0 ? dx : Math.max(0, Math.min(dx / 2, 28)));
        }}
        onPointerUp={(event) => {
          const origin = start.current;
          if (!origin || origin.id !== event.pointerId) return;
          const dx = event.clientX - origin.x;
          const dy = Math.abs(event.clientY - origin.y);
          resetSwipe();
          if (Math.abs(dx) < REPLY_DISTANCE || Math.abs(dx) <= dy * 1.5) return;
          if (dx > 0) {
            completedSwipe.current = true;
            onReply(message);
          } else if (outgoing) {
            completedSwipe.current = true;
            setShowStatus((shown) => !shown);
          }
        }}
        onClickCapture={(event) => {
          if (completedSwipe.current && event.detail > 0 && event.target instanceof Element && event.target.closest('[data-media-preview]')) {
            event.stopPropagation();
          }
        }}
        onPointerCancel={resetSwipe}
        onLostPointerCapture={resetSwipe}
      >
        {hasQuote && <ReplyQuote message={quoted} peerName={peerName} />}
        {hasInlineTime ? (
          <HStack gap={2} align="end">
            {children}
            {messageTime}
          </HStack>
        ) : isMedia ? (
          <>
            {children}
            <HStack align="center" hAlign="end" paddingInline={isInlineVisual ? 2 : undefined}>{messageTime}</HStack>
          </>
        ) : (
          <Text as="p" type="inherit" color="inherit" style={{ display: 'flow-root', margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
            <Text type="inherit" color="inherit" dir="auto">{children}</Text>
            {messageTime}
          </Text>
        )}
      </ChatMessageBubble>
      {statusWidth && (
        <VStack
          width={statusWidth}
          paddingInlineStart={2}
          gap={0}
          hAlign="start"
          role="status"
          aria-label="Message status"
          aria-hidden={!showStatus}
          style={{ position: 'absolute', right: 0, top: 'var(--spacing-3)', overflow: 'hidden', pointerEvents: 'none' }}
        >
          <Text type="supporting" size="sm">{status}</Text>
          {isRead && message.readAt && <Timestamp value={message.readAt} format="relative" isLive hasTooltip={false} />}
        </VStack>
      )}
    </ChatMessage>
  );
}
