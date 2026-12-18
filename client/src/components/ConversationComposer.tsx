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
        gap={2}
        padding={3}
        width="100%"
        style={{
          borderTop: '1px solid var(--color-border)',
          background: 'var(--color-surface)',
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
              borderRadius: '8px',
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
              borderRadius: '10px',
              background: 'var(--color-surface-secondary, var(--color-surface))',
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
            <IconButton
              variant="ghost"
              size="sm"
              label="Attach file"
              icon={<PaperclipIcon />}
              isDisabled={uploading}
              onClick={() => openPicker('*/*')}
            />
            <IconButton
              variant="ghost"
              size="sm"
              label="Attach photo or video"
              icon={<CameraIcon />}
              isDisabled={uploading}
              onClick={() => openPicker('image/*,video/*')}
            />
            <IconButton
              variant={sensitive ? 'secondary' : 'ghost'}
              size="sm"
              label={sensitive ? 'Disable sensitive warning' : 'Mark as sensitive'}
              icon={<EyeOffIcon />}
              isDisabled={uploading}
              onClick={() => setSensitive((s) => !s)}
            />
            {onOpenTimeLock && (
              <IconButton
                variant="ghost"
                size="sm"
                label="Schedule time-locked message"
                icon={<ClockIcon />}
                isDisabled={uploading}
                onClick={onOpenTimeLock}
              />
            )}
            {onOpenContextLock && (
              <IconButton
                variant="ghost"
                size="sm"
                label="Send context-verified locked message or document"
                icon={<LockIcon />}
                isDisabled={uploading}
                onClick={onOpenContextLock}
              />
            )}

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
