import { useEffect, useRef, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { ChatComposerInput } from '@astryxdesign/core/Chat';
import { IconButton } from '@astryxdesign/core/IconButton';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Text } from '@astryxdesign/core/Text';
import { useToast } from '@astryxdesign/core/Toast';
import { formatFileSize, mediaCategory, type ViewOnce } from '@relayview/shared/payload';
import { MAX_MEDIA_BYTES } from '@relayview/shared/types';
import type { DisplayMessage } from '../lib/controller.ts';
import { useVoiceRecorder } from '../lib/useVoiceRecorder.ts';
import { AudioMessagePlayer } from './AudioMessagePlayer.tsx';
import {
  CameraIcon,
  ClockIcon,
  CloseIcon,
  EyeOffIcon,
  LockIcon,
  PlusIcon,
  MicIcon,
  PaperclipIcon,
  SendIcon,
  StopIcon,
  ViewOnceIcon,
} from './Icons.tsx';
import { MediaSendPreview } from './MediaSendPreview.tsx';
import { ReplyDraft } from './ReplyMessage.tsx';

function AudioPreview({ file }: { file: File }) {
  const [url, setUrl] = useState<string>();

  useEffect(() => {
    const objectUrl = URL.createObjectURL(file);
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [file]);

  return url && <AudioMessagePlayer key={url} url={url} />;
}

function formatTimer(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function ConversationComposer({
  composerRef,
  reply,
  onCancelReply,
  peerName,
  onTyping,
  onSend,
  onOpenTimeLock,
  onOpenContextLock,
}: {
  composerRef: React.Ref<HTMLDivElement>;
  reply: DisplayMessage | null;
  onCancelReply: () => void;
  peerName?: string;
  onTyping: () => void;
  onSend: (
    value: string,
    replyToId?: string,
    file?: File,
    viewOnce?: ViewOnce,
    durationSeconds?: number,
    sensitive?: boolean,
  ) => Promise<{ ok: boolean }>;
  onOpenTimeLock?: () => void;
  onOpenContextLock?: () => void;
}) {
  const showToast = useToast();
  const fileInput = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [audioViewOnce, setAudioViewOnce] = useState(false);
  const [sensitive, setSensitive] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [recSeconds, setRecSeconds] = useState(0);
  const [actionsOpen, setActionsOpen] = useState(false);
  const actionsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!actionsOpen) return;
    function onPointerDown(event: PointerEvent) {
      if (!actionsRef.current?.contains(event.target as Node)) setActionsOpen(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setActionsOpen(false);
    }
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [actionsOpen]);

  const category = file ? mediaCategory(file.type) : undefined;
  const isVisualMedia = category === 'image' || category === 'video';
  const pendingFile = isVisualMedia ? null : file;

  const recorder = useVoiceRecorder((recording, durationSeconds) => {
    const replyToId = reply?.messageId;
    onCancelReply();
    void uploadAttachment('', recording, replyToId, undefined, durationSeconds);
  }, (body) => showToast({ body }));

  const isRecording = recorder.phase !== 'idle';
  const canSend = !!value.trim() || !!pendingFile;
  const sendLabel = pendingFile ? (category === 'audio' ? 'Send audio' : 'Send file') : 'Send message';

  useEffect(() => {
    if (recorder.phase !== 'recording') {
      setRecSeconds(0);
      return;
    }
    const id = setInterval(() => setRecSeconds((s) => s + 1), 1000);
    return () => clearInterval(id);
  }, [recorder.phase]);

  function openPicker(accept: string) {
    const input = fileInput.current;
    if (!input) return;
    input.accept = accept;
    input.click();
  }

  async function submit(text: string, attachment: File | null, viewOnce?: ViewOnce) {
    if (uploading || isRecording || (!attachment && !text.trim())) return;
    const replyToId = reply?.messageId;
    const markSensitive = sensitive;
    setValue('');
    setSensitive(false);
    onCancelReply();
    if (!attachment) {
      await onSend(text, replyToId, undefined, undefined, undefined, markSensitive || undefined);
      return;
    }
    setFile(null);
    setAudioViewOnce(false);
    await uploadAttachment(text, attachment, replyToId, viewOnce, undefined, markSensitive || undefined);
  }

  async function uploadAttachment(
    text: string,
    attachment: File,
    replyToId?: string,
    viewOnce?: ViewOnce,
    durationSeconds?: number,
    markSensitive?: boolean,
  ) {
    setUploading(true);
    try {
      const result = await onSend(text, replyToId, attachment, viewOnce, durationSeconds, markSensitive);
      if (!result.ok) showToast({ body: 'Could not send message.' });
    } catch {
      showToast({ body: 'Could not send attachment.' });
    } finally {
      setUploading(false);
    }
  }

  function runAction(fn: () => void) {
    setActionsOpen(false);
    fn();
  }

  const composerActions: { label: string; icon: React.ReactNode; onSelect: () => void; toggle?: boolean }[] = [
    { label: 'Attach file', icon: <PaperclipIcon />, onSelect: () => runAction(() => openPicker('*/*')) },
    {
      label: 'Photo or video',
      icon: <CameraIcon />,
      onSelect: () => runAction(() => openPicker('image/*,video/*')),
    },
    {
      label: 'Sensitive-content warning',
      icon: <EyeOffIcon />,
      toggle: true,
      onSelect: () => runAction(() => setSensitive((v) => !v)),
    },
    ...(onOpenTimeLock
      ? [{ label: 'Time-locked message', icon: <ClockIcon />, onSelect: () => runAction(onOpenTimeLock) }]
      : []),
    ...(onOpenContextLock
      ? [{ label: 'Locked message or document', icon: <LockIcon />, onSelect: () => runAction(onOpenContextLock) }]
      : []),
  ];

  return (
    <>
      <input
        ref={fileInput}
        type="file"
        style={{ display: 'none' }}
        onChange={(event) => {
          const picked = event.target.files?.[0];
          event.target.value = '';
          if (!picked) return;
          if (picked.size > MAX_MEDIA_BYTES) {
            showToast({ body: `File exceeds the ${formatFileSize(MAX_MEDIA_BYTES)} limit.` });
            return;
          }
          setAudioViewOnce(false);
          setFile(picked);
        }}
      />

      <VStack
        ref={composerRef}
        className="cc-composer"
        gap={2}
        padding={3}
        width="100%"
        style={{
          border: '1px solid var(--color-border)',
          borderRadius: '26px',
          backgroundColor: 'var(--color-background-surface)',
          flexShrink: 0,
        }}
      >
        {reply && <ReplyDraft message={reply} peerName={peerName} onCancel={onCancelReply} />}

        {sensitive && !isRecording && (
          <HStack
            gap={2}
            align="center"
            justify="between"
            paddingInline={3}
            paddingBlock={1}
            width="100%"
            style={{
              border: '1px solid var(--color-border)',
              borderRadius: '16px',
            }}
          >
            <HStack gap={1} align="center">
              <EyeOffIcon width={14} height={14} />
              <Text size="sm">Sensitive-content warning enabled for next message</Text>
            </HStack>
            <Button variant="ghost" size="sm" label="Off" onClick={() => setSensitive(false)} />
          </HStack>
        )}

        {pendingFile && (
          <HStack gap={2} align="center" justify="between" width="100%" paddingInline={2}>
            <VStack gap={1} hAlign="start" style={{ flex: 1, minWidth: 0 }}>
              {category === 'audio' ? (
                <AudioPreview file={pendingFile} />
              ) : (
                <Text size="sm" display="block" maxLines={1}>
                  {pendingFile.name} ({formatFileSize(pendingFile.size)})
                </Text>
              )}
            </VStack>
            {category === 'audio' && (
              <IconButton
                variant={audioViewOnce ? 'secondary' : 'ghost'}
                size="sm"
                label="View once audio"
                icon={<ViewOnceIcon />}
                onClick={() => setAudioViewOnce((v) => !v)}
              />
            )}
            <IconButton
              variant="ghost"
              size="sm"
              label="Remove attachment"
              icon={<CloseIcon />}
              onClick={() => {
                setFile(null);
                setAudioViewOnce(false);
              }}
            />
          </HStack>
        )}

        {/* Tap-to-record active voice recording bar */}
        {isRecording ? (
          <HStack
            gap={3}
            align="center"
            justify="between"
            width="100%"
            paddingInline={3}
            paddingBlock={2}
            style={{
              border: '1px solid var(--color-border)',
              borderRadius: '18px',
              backgroundColor: 'var(--color-background-muted)',
            }}
          >
            <HStack gap={2} align="center">
              <span
                style={{
                  width: '10px',
                  height: '10px',
                  borderRadius: '50%',
                  background: '#dc2626',
                  display: 'inline-block',
                }}
              />
              <Text size="sm" style={{ fontWeight: 600 }}>
                {recorder.phase === 'requesting' ? 'Requesting microphone…' : `Recording ${formatTimer(recSeconds)}`}
              </Text>
            </HStack>
            <HStack gap={2} align="center">
              <Button variant="ghost" size="sm" label="Cancel" onClick={() => recorder.cancel()} />
              <Button
                variant="primary"
                size="sm"
                icon={<StopIcon width={14} height={14} />}
                label="Send voice"
                isDisabled={recorder.phase !== 'recording'}
                onClick={() => recorder.stop()}
              />
            </HStack>
          </HStack>
        ) : (
          <HStack gap={1} align="end" width="100%">
            {/* Compact actions menu: every composer action lives behind one + button */}
            <div ref={actionsRef} style={{ position: 'relative', flexShrink: 0 }}>
              <div style={{ position: 'relative', display: 'inline-flex' }}>
                <IconButton
                  variant={actionsOpen ? 'secondary' : 'ghost'}
                  label={actionsOpen ? 'Close message options' : 'Message options'}
                  icon={
                    <PlusIcon
                      style={{
                        transform: actionsOpen ? 'rotate(45deg)' : undefined,
                        transition: 'transform 0.15s ease',
                      }}
                    />
                  }
                  isDisabled={uploading}
                  onClick={() => setActionsOpen((o) => !o)}
                />
                {sensitive && (
                  <span
                    aria-hidden="true"
                    title="Sensitive-content warning on"
                    style={{
                      position: 'absolute',
                      top: '4px',
                      right: '4px',
                      width: '8px',
                      height: '8px',
                      borderRadius: '50%',
                      background: 'var(--color-accent)',
                      border: '2px solid var(--color-background-body)',
                      boxSizing: 'content-box',
                      pointerEvents: 'none',
                    }}
                  />
                )}
              </div>

              {actionsOpen && (
                <div
                  role="menu"
                  aria-label="Message options"
                  style={{
                    position: 'absolute',
                    bottom: 'calc(100% + 8px)',
                    left: 0,
                    zIndex: 20,
                    minWidth: '232px',
                    maxWidth: 'calc(100vw - 32px)',
                    padding: '6px',
                    borderRadius: '12px',
                    border: '1px solid var(--color-border)',
                    backgroundColor: 'var(--color-background-popover)',
                    boxShadow: '0 8px 24px var(--color-shadow)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '2px',
                  }}
                >
                  {composerActions.map((action) => (
                    <button
                      key={action.label}
                      type="button"
                      role={action.toggle ? 'menuitemcheckbox' : 'menuitem'}
                      aria-checked={action.toggle ? sensitive : undefined}
                      onClick={action.onSelect}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '10px',
                        width: '100%',
                        padding: '9px 10px',
                        border: 0,
                        borderRadius: '8px',
                        background: 'transparent',
                        color: 'var(--color-text-primary)',
                        font: 'inherit',
                        fontSize: '0.88rem',
                        textAlign: 'left',
                        cursor: 'pointer',
                      }}
                      onMouseEnter={(e) => {
                        e.currentTarget.style.backgroundColor = 'var(--color-overlay-hover)';
                      }}
                      onMouseLeave={(e) => {
                        e.currentTarget.style.backgroundColor = 'transparent';
                      }}
                    >
                      <span style={{ display: 'inline-flex', color: 'var(--color-icon-secondary)' }}>{action.icon}</span>
                      <span style={{ flex: 1 }}>{action.label}</span>
                      {action.toggle && sensitive && (
                        <span style={{ fontSize: '0.76rem', color: 'var(--color-text-secondary)' }}>On</span>
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div style={{ flex: 1, minWidth: 0 }}>
              <ChatComposerInput
                placeholder={pendingFile ? 'Add a caption…' : 'Message…'}
                value={value}
                onChange={(next) => {
                  setValue(next);
                  if (next.trim()) onTyping();
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey) {
                    event.preventDefault();
                    if (canSend) void submit(value, pendingFile, audioViewOnce || undefined);
                  }
                }}
              />
            </div>

            {canSend ? (
              <IconButton
                variant="primary"
                label={sendLabel}
                icon={<SendIcon />}
                isLoading={uploading}
                isDisabled={uploading}
                onClick={() => void submit(value, pendingFile, audioViewOnce || undefined)}
              />
            ) : (
              <IconButton
                variant="secondary"
                label="Record voice message"
                icon={<MicIcon />}
                isDisabled={uploading}
                onClick={() => void recorder.start()}
              />
            )}
          </HStack>
        )}
      </VStack>

      {file && isVisualMedia && (
        <MediaSendPreview
          file={file}
          isPhoto={category === 'image'}
          initialCaption={value}
          onClose={() => setFile(null)}
          onSend={(caption, viewOnce) => void submit(caption, file, viewOnce)}
        />
      )}
    </>
  );
}
