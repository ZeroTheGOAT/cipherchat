import { useRef, useState, type ReactNode } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { ChatMessage, ChatMessageBubble } from '@astryxdesign/core/Chat';
import { IconButton } from '@astryxdesign/core/IconButton';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Timestamp } from '@astryxdesign/core/Timestamp';
import { mediaCategory, previewTextForPayload } from '@relayview/shared/payload';
import type { DisplayMessage } from '../lib/controller.ts';
import { CloseIcon, EditIcon, EyeOffIcon, ReplyIcon, SmileIcon, TrashIcon } from './Icons.tsx';

const SWIPE_THRESHOLD = 40;
const MAX_SWIPE = 72;
const QUICK_EMOJIS = ['👍', '❤️', '😂', '😮', '😢', '🙏'];

function messageAuthor(message: DisplayMessage, peerName?: string): string {
  if (message.direction === 'out') return 'You';
  return message.senderUsername ?? peerName ?? 'Contact';
}

function messageSnippet(message: DisplayMessage): string {
  if (message.payload) return previewTextForPayload(message.payload);
  return message.plaintext ?? 'Encrypted message';
}

export function useReplyDraft() {
  const [reply, setReply] = useState<DisplayMessage | null>(null);
  const composerRef = useRef<HTMLDivElement>(null);

  return {
    reply,
    composerRef,
    selectReply(message: DisplayMessage) {
      setReply(message);
      composerRef.current?.querySelector<HTMLElement>('textarea, input')?.focus();
    },
    cancelReply() {
      setReply(null);
    },
  };
}

export function ReplyDraft({ message, peerName, onCancel }: {
  message: DisplayMessage;
  peerName?: string;
  onCancel: () => void;
}) {
  return (
    <HStack
      role="group"
      aria-label="Replying to message"
      gap={2}
      align="center"
      justify="between"
      width="100%"
      paddingInline={3}
      paddingBlock={2}
      style={{
        borderInlineStart: '3px solid var(--cc-selected-bar, var(--color-border-emphasized))',
        borderRadius: '14px',
        backgroundColor: 'var(--color-background-muted)',
      }}
    >
      <VStack gap={0} hAlign="start" style={{ flex: 1, minWidth: 0 }}>
        <Text size="sm">Replying to {messageAuthor(message, peerName)}</Text>
        <Text type="supporting" size="sm" display="block" maxLines={1}>
          {messageSnippet(message)}
        </Text>
      </VStack>
      <IconButton variant="ghost" size="sm" label="Cancel reply" icon={<CloseIcon />} onClick={onCancel} />
    </HStack>
  );
}

function ReplyQuote({ message, peerName, onJump }: {
  message?: DisplayMessage;
  peerName?: string;
  onJump?: (messageId: string) => void;
}) {
  const clickable = !!message && !!onJump;
  return (
    <div
      role={clickable ? 'button' : undefined}
      tabIndex={clickable ? 0 : undefined}
      onClick={clickable ? () => onJump(message.messageId) : undefined}
      onKeyDown={
        clickable
          ? (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onJump(message.messageId);
              }
            }
          : undefined
      }
      style={{
        width: '100%',
        paddingInlineStart: 'var(--spacing-2)',
        borderInlineStart: '2px solid currentColor',
        opacity: 0.85,
        marginBottom: 'var(--spacing-1)',
        cursor: clickable ? 'pointer' : 'default',
        textAlign: 'left',
      }}
    >
      {message ? (
        <VStack gap={0} hAlign="start" width="100%">
          <Text size="sm" color="inherit" style={{ fontWeight: 600 }}>
            {messageAuthor(message, peerName)}
          </Text>
          <Text size="sm" color="inherit" display="block" maxLines={1} style={{ opacity: 0.8 }}>
            {messageSnippet(message)}
          </Text>
        </VStack>
      ) : (
        <Text size="sm" color="inherit" style={{ opacity: 0.7 }}>
          Original message unavailable
        </Text>
      )}
    </div>
  );
}

export function ReplyMessage({
  message,
  quoted,
  peerName,
  name,
  metadata,
  currentUserId,
  isHighlighted,
  onReply,
  onJumpToMessage,
  onEdit,
  onDelete,
  onToggleReaction,
  children,
}: {
  message: DisplayMessage;
  quoted?: DisplayMessage;
  peerName?: string;
  name?: string;
  metadata?: ReactNode;
  currentUserId?: string;
  isHighlighted?: boolean;
  onReply: (message: DisplayMessage) => void;
  onJumpToMessage?: (messageId: string) => void;
  onEdit?: (messageId: string, newText: string) => Promise<unknown>;
  onDelete?: (messageId: string) => Promise<unknown>;
  onToggleReaction?: (messageId: string, emoji: string) => Promise<unknown>;
  children: ReactNode;
}) {
  const outgoing = message.direction === 'out';
  const mediaPayload = message.payload?.kind === 'media' ? message.payload : null;
  const isMedia = !!mediaPayload;
  const isContextLocked = message.payload?.kind === 'context_locked';
  const category = mediaPayload ? mediaCategory(mediaPayload.mimeType) : undefined;
  const isInlineVisual = !!mediaPayload && !mediaPayload.viewOnce && (category === 'image' || category === 'video');
  const hasInlineTime = !!mediaPayload && !isInlineVisual && !mediaPayload.caption;
  const isInlineAudio = !!mediaPayload && !mediaPayload.viewOnce && category === 'audio';
  const isFileCard = !!mediaPayload && category !== 'audio' && category !== 'image' && category !== 'video';
  const hasQuote = !!message.payload?.replyToId;
  const isSensitiveText = message.payload?.kind === 'text' && message.payload.sensitive === true;
  const canEdit = outgoing && message.payload?.kind === 'text' && !!onEdit;

  const [sensitiveRevealed, setSensitiveRevealed] = useState(!isSensitiveText);
  const [hovered, setHovered] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editDraft, setEditDraft] = useState('');
  const [editBusy, setEditBusy] = useState(false);

  const [offset, setOffset] = useState(0);
  const [showStatus, setShowStatus] = useState(false);
  const drag = useRef<{ id: number; startX: number; startY: number; locked: 'x' | 'y' | null } | null>(null);
  const completedSwipe = useRef(false);

  function resetSwipe() {
    drag.current = null;
    setOffset(0);
  }

  const time = new Date(message.clientSentAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const isRead = message.sendState === 'read';
  const status = outgoing
    ? isRead
      ? 'Read'
      : message.sendState === 'delivered'
        ? 'Delivered'
        : message.sendState === 'queued'
          ? 'Sent'
          : message.sendState === 'sending'
            ? 'Sending…'
            : message.sendState === 'expired'
              ? 'Expired'
              : message.sendState === 'failed'
                ? 'Failed'
                : undefined
    : undefined;

  const statusWidth = status ? (showStatus ? '5rem' : offset < 0 ? `${-offset}px` : undefined) : undefined;
  const messageTime = (
    <Text
      type="supporting"
      size="sm"
      color="inherit"
      style={{
        opacity: 0.72,
        whiteSpace: 'nowrap',
        ...(hasInlineTime ? {} : { float: 'inline-end', marginInlineStart: 'var(--spacing-2)' }),
      }}
    >
      {message.editedAt ? '(edited) ' : ''}{time}
    </Text>
  );

  const reactionEntries = Object.entries(message.reactions ?? {}).filter(([, users]) => users.length > 0);

  async function saveEdit() {
    if (!onEdit || !editDraft.trim()) return;
    setEditBusy(true);
    await onEdit(message.messageId, editDraft.trim());
    setEditBusy(false);
    setEditing(false);
  }

  return (
    <div
      data-message-id={message.messageId}
      onMouseEnter={() => {
        // Touch screens emulate hover after a tap; keep actions hover-only so phones use swipe gestures.
        if (window.matchMedia('(hover: hover)').matches) setHovered(true);
      }}
      onMouseLeave={() => {
        setHovered(false);
        setPickerOpen(false);
      }}
      style={{
        width: '100%',
        borderRadius: '10px',
        background: isHighlighted ? 'rgba(128, 128, 128, 0.16)' : 'transparent',
        transition: 'background 0.35s ease',
        padding: isHighlighted ? '2px 4px' : undefined,
      }}
    >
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
        <VStack gap={1} hAlign={outgoing ? 'end' : 'start'} style={{ maxWidth: '100%' }}>
          {name && !outgoing && (
            <Text type="supporting" size="sm" style={{ fontWeight: 600, paddingInlineStart: '4px' }}>
              {name}
            </Text>
          )}
          <ChatMessageBubble
            variant={isInlineVisual ? 'ghost' : 'filled'}
            style={{
              ...(isInlineVisual ? { overflow: 'hidden', padding: 0 } : {}),
              ...(isInlineAudio ? { width: '17.5rem', maxWidth: '100%', paddingInline: 'var(--spacing-2)' } : {}),
              ...(isFileCard ? { width: '20rem', maxWidth: '100%' } : {}),
              ...(isContextLocked ? { maxWidth: '340px' } : {}),
              ...(offset ? { transform: `translateX(${offset}px)` } : { transition: 'transform 160ms ease' }),
              touchAction: 'pan-y',
            }}
            onPointerDown={(event) => {
              if (event.button > 0) return;
              completedSwipe.current = false;
              drag.current = { id: event.pointerId, startX: event.clientX, startY: event.clientY, locked: null };
            }}
            onPointerMove={(event) => {
              const d = drag.current;
              if (!d || d.id !== event.pointerId) return;
              const dx = event.clientX - d.startX;
              const dy = event.clientY - d.startY;
              if (!d.locked && (Math.abs(dx) > 8 || Math.abs(dy) > 8)) {
                d.locked = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
                // Don't call setPointerCapture here: on touch screens it fires lostpointercapture
                // immediately, which reset the swipe before pointerup (breaking swipe reply/status).
              }
              if (d.locked !== 'x') return;
              const clamped = Math.max(outgoing ? -MAX_SWIPE : 0, Math.min(MAX_SWIPE, dx));
              setOffset(clamped);
            }}
            onPointerUp={(event) => {
              const d = drag.current;
              if (!d || d.id !== event.pointerId) return;
              const dx = event.clientX - d.startX;
              resetSwipe();
              if (d.locked !== 'x' || Math.abs(dx) < SWIPE_THRESHOLD) return;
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
            {hasQuote && <ReplyQuote message={quoted} peerName={peerName} onJump={onJumpToMessage} />}

            {editing ? (
              <VStack gap={2} width="100%" style={{ minWidth: '210px' }}>
                <TextInput label="Edit message" isLabelHidden value={editDraft} onChange={setEditDraft} />
                <HStack gap={2} justify="end" width="100%">
                  <Button variant="ghost" size="sm" label="Cancel" onClick={() => setEditing(false)} />
                  <Button variant="secondary" size="sm" label="Save" isLoading={editBusy} onClick={() => void saveEdit()} />
                </HStack>
              </VStack>
            ) : isSensitiveText && !sensitiveRevealed ? (
              <HStack gap={2} align="center">
                <EyeOffIcon width={14} height={14} />
                <Text size="sm" color="inherit">Sensitive message</Text>
                <Button variant="ghost" size="sm" label="Reveal" onClick={() => setSensitiveRevealed(true)} />
              </HStack>
            ) : hasInlineTime ? (
              <HStack gap={2} align="end">
                {children}
                {messageTime}
              </HStack>
            ) : isMedia || isContextLocked ? (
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

          {metadata}

          {/* Reactions row */}
          {reactionEntries.length > 0 && (
            <HStack gap={1} wrap="wrap">
              {reactionEntries.map(([emoji, users]) => {
                const mine = currentUserId ? users.includes(currentUserId) : false;
                return (
                  <button
                    key={emoji}
                    type="button"
                    onClick={() => void onToggleReaction?.(message.messageId, emoji)}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '4px',
                      padding: '2px 7px',
                      borderRadius: '999px',
                      border: mine
                        ? '1px solid var(--color-accent)'
                        : '1px solid var(--color-border)',
                      backgroundColor: 'var(--color-background-surface)',
                      color: 'var(--color-text-primary)',
                      fontSize: '0.78rem',
                      cursor: 'pointer',
                    }}
                  >
                    <span>{emoji}</span>
                    <span style={{ opacity: 0.75 }}>{users.length}</span>
                  </button>
                );
              })}
            </HStack>
          )}

          {/* Subtle message action bar (reply, react, edit, delete) */}
          {!editing && (hovered || pickerOpen) && (
            <HStack gap={1} align="center" style={{ opacity: 0.85 }}>
              <IconButton
                variant="ghost"
                size="sm"
                label="Reply"
                icon={<ReplyIcon width={14} height={14} />}
                onClick={() => onReply(message)}
              />
              {onToggleReaction && (
                <IconButton
                  variant="ghost"
                  size="sm"
                  label="React"
                  icon={<SmileIcon width={14} height={14} />}
                  onClick={() => setPickerOpen((o) => !o)}
                />
              )}
              {canEdit && (
                <IconButton
                  variant="ghost"
                  size="sm"
                  label="Edit message"
                  icon={<EditIcon width={14} height={14} />}
                  onClick={() => {
                    setEditDraft(message.plaintext ?? '');
                    setEditing(true);
                  }}
                />
              )}
              {onDelete && (
                <IconButton
                  variant="ghost"
                  size="sm"
                  label="Delete message"
                  icon={<TrashIcon width={14} height={14} />}
                  onClick={() => void onDelete(message.messageId)}
                />
              )}
            </HStack>
          )}

          {pickerOpen && onToggleReaction && (
            <HStack
              gap={1}
              padding={1}
              style={{
                border: '1px solid var(--color-border)',
                borderRadius: '999px',
                backgroundColor: 'var(--color-background-popover)',
                boxShadow: '0 2px 10px var(--color-shadow)',
              }}
            >
              {QUICK_EMOJIS.map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  onClick={() => {
                    setPickerOpen(false);
                    void onToggleReaction(message.messageId, emoji);
                  }}
                  style={{
                    border: 0,
                    background: 'transparent',
                    cursor: 'pointer',
                    fontSize: '1rem',
                    padding: '2px 5px',
                    borderRadius: '6px',
                  }}
                >
                  {emoji}
                </button>
              ))}
            </HStack>
          )}
        </VStack>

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
    </div>
  );
}
