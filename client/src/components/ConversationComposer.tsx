import { useEffect, useRef, useState } from 'react';
import { ChatComposerInput } from '@astryxdesign/core/Chat';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Text } from '@astryxdesign/core/Text';
import { useToast } from '@astryxdesign/core/Toast';
import { formatFileSize, mediaCategory, type ViewOnce } from '@relayview/shared/payload';
import { MAX_MEDIA_BYTES } from '@relayview/shared/types';
import type { DisplayMessage } from '../lib/controller.ts';
import { useVoiceRecorder } from '../lib/useVoiceRecorder.ts';
import { AudioMessagePlayer } from './AudioMessagePlayer.tsx';
import { CameraIcon, CloseIcon, MicIcon, PaperclipIcon, SendIcon, ViewOnceIcon } from './Icons.tsx';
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

const CANCEL_SWIPE_DISTANCE = 64;

export function ConversationComposer({ composerRef, reply, onCancelReply, peerName, onTyping, onSend }: {
  composerRef: React.Ref<HTMLDivElement>;
  reply: DisplayMessage | null;
  onCancelReply: () => void;
  peerName?: string;
  onTyping: () => void;
  onSend: (value: string, replyToId?: string, file?: File, viewOnce?: ViewOnce, durationSeconds?: number) => Promise<{ ok: boolean }>;
}) {
  const showToast = useToast();
  const fileInput = useRef<HTMLInputElement>(null);
  const heldPointer = useRef<{ id: number; startX: number } | null>(null);
  const heldKey = useRef<string | null>(null);
  const [value, setValue] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [audioViewOnce, setAudioViewOnce] = useState(false);
  const [uploading, setUploading] = useState(false);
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

  function cancelRecording() {
    heldPointer.current = null;
    heldKey.current = null;
    recorder.cancel();
  }

  function openPicker(accept: string) {
    const input = fileInput.current;
    if (!input) return;
    input.accept = accept;
    input.click();
  }

  async function submit(text: string, attachment: File | null, viewOnce?: ViewOnce) {
    if (uploading || isRecording || (!attachment && !text.trim())) return;
    const replyToId = reply?.messageId;
    setValue('');
    onCancelReply();
    if (!attachment) {
      await onSend(text, replyToId);
      return;
    }
    setFile(null);
    setAudioViewOnce(false);
    await uploadAttachment(text, attachment, replyToId, viewOnce);
  }

  async function uploadAttachment(text: string, attachment: File, replyToId?: string, viewOnce?: ViewOnce, durationSeconds?: number) {
    setUploading(true);
    try {
      const result = await onSend(text, replyToId, attachment, viewOnce, durationSeconds);
      if (!result.ok) showToast({ body: 'Could not send attachment.' });
    } catch {
      showToast({ body: 'Could not send attachment.' });
    } finally {
      setUploading(false);
    }
  }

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
            showToast({ body: `File exceeds ${formatFileSize(MAX_MEDIA_BYTES)} limit.` });
            return;
          }
          setFile(picked);
          setAudioViewOnce(false);
        }}
      />
      <VStack
        ref={composerRef}
        gap={1}
        width="100%"
      >
        {reply && <ReplyDraft message={reply} peerName={peerName} onCancel={onCancelReply} />}
        {pendingFile && (
          <HStack gap={2} align="center" padding={2} width="100%">
            <VStack gap={1} hAlign="start" style={{ flex: 1, minWidth: 0 }}>
              <Text size="sm" display="block" maxLines={1}>{pendingFile.name}</Text>
              {category === 'audio' ? (
                <AudioPreview file={pendingFile} />
              ) : (
                <Text type="supporting" size="sm">{formatFileSize(pendingFile.size)}</Text>
              )}
            </VStack>
            {category === 'audio' && (
              <IconButton
                label="Limit audio to one play"
                tooltip="View once"
                aria-pressed={audioViewOnce}
                variant={audioViewOnce ? 'primary' : 'ghost'}
                icon={<Icon icon={ViewOnceIcon} />}
                onClick={() => setAudioViewOnce((selected) => !selected)}
              />
            )}
            <IconButton label="Remove attachment" variant="ghost" size="md" icon={<CloseIcon />} onClick={() => setFile(null)} />
          </HStack>
        )}
        <HStack align="end" gap={2} width="100%">
          <HStack
            gap={0}
            align="center"
            paddingInlineStart={3}
            paddingInlineEnd={1}
            paddingBlock={1}
            style={{
              flex: 1,
              minWidth: 0,
              minHeight: 'var(--spacing-10)',
              borderRadius: 'calc(var(--spacing-10) / 2)',
              background: 'var(--color-background-popover)',
              border: 'var(--border-width) solid var(--color-border)',
            }}
          >
            {isRecording ? (
              <>
                <Text type="supporting" role="status" style={{ flex: 1 }}>
                  {recorder.phase === 'requesting' ? 'Waiting for microphone…' : recorder.phase === 'finishing' ? 'Preparing audio…' : 'Recording voice message…'}
                </Text>
                <IconButton label="Cancel recording" variant="ghost" icon={<CloseIcon />} onClick={cancelRecording} />
              </>
            ) : (
              <>
                <ChatComposerInput
                  value={value}
                  onChange={(text) => {
                    setValue(text);
                    if (text.trim()) onTyping();
                  }}
                  onSubmit={(text) => void submit(text, pendingFile, audioViewOnce || undefined)}
                  placeholder={pendingFile ? 'Add a caption…' : 'Message'}
                  maxRows={5}
                  isDisabled={uploading}
                  style={{ flex: 1, minWidth: 0 }}
                />
                <IconButton
                  label="Attach photo, video or file"
                  variant="ghost"
                  icon={<PaperclipIcon />}
                  isDisabled={uploading}
                  onClick={() => openPicker('')}
                />
                <IconButton
                  label="Add photo"
                  variant="ghost"
                  icon={<CameraIcon />}
                  isDisabled={uploading}
                  onClick={() => openPicker('image/*')}
                />
              </>
            )}
          </HStack>
          <IconButton
            label={canSend || uploading ? sendLabel : 'Record voice message'}
            tooltip={!canSend && !isRecording && !uploading ? 'Hold to record, release to send' : undefined}
            variant="primary"
            icon={isRecording ? <Icon icon="stop" /> : canSend || uploading ? <SendIcon /> : <MicIcon />}
            isLoading={uploading || recorder.phase === 'finishing'}
            style={{
              borderRadius: 'var(--radius-full)',
              width: 'var(--spacing-10)',
              height: 'var(--spacing-10)',
              flexShrink: 0,
              touchAction: canSend ? undefined : 'none',
              userSelect: 'none',
            }}
            onPointerDown={(event) => {
              if (canSend || uploading || isRecording || !event.isPrimary || event.button !== 0) return;
              heldPointer.current = { id: event.pointerId, startX: event.clientX };
              event.currentTarget.setPointerCapture(event.pointerId);
              void recorder.start();
            }}
            onPointerMove={(event) => {
              const held = heldPointer.current;
              if (held?.id === event.pointerId && held.startX - event.clientX >= CANCEL_SWIPE_DISTANCE) cancelRecording();
            }}
            onPointerUp={(event) => {
              if (heldPointer.current?.id !== event.pointerId) return;
              heldPointer.current = null;
              recorder.stop();
            }}
            onLostPointerCapture={(event) => {
              if (heldPointer.current?.id === event.pointerId) cancelRecording();
            }}
            onPointerCancel={(event) => {
              if (heldPointer.current?.id === event.pointerId) cancelRecording();
            }}
            onContextMenu={(event) => {
              if (!canSend) event.preventDefault();
            }}
            onKeyDown={(event) => {
              if (isRecording && event.key === 'Escape') {
                cancelRecording();
                return;
              }
              if (canSend || uploading || (event.key !== ' ' && event.key !== 'Enter')) return;
              event.preventDefault();
              if (event.repeat || isRecording) return;
              heldKey.current = event.key;
              void recorder.start();
            }}
            onKeyUp={(event) => {
              if (heldKey.current !== event.key) return;
              event.preventDefault();
              heldKey.current = null;
              recorder.stop();
            }}
            onBlur={() => {
              if (heldKey.current) cancelRecording();
            }}
            onClick={(event) => {
              if (canSend) void submit(value, pendingFile, audioViewOnce || undefined);
              else if (event.detail === 0 && !uploading) {
                if (isRecording) recorder.stop();
                else void recorder.start();
              }
            }}
          />
        </HStack>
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
