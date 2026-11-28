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
import { CameraIcon, CloseIcon, MicIcon, PaperclipIcon, SendIcon } from './Icons.tsx';
import { MediaSendPreview } from './MediaSendPreview.tsx';
import { ReplyDraft } from './ReplyMessage.tsx';

function AudioPreview({ file }: { file: File }) {
  const [url, setUrl] = useState<string>();

  useEffect(() => {
    const objectUrl = URL.createObjectURL(file);
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [file]);

  return <audio src={url} controls aria-label="Audio preview" style={{ width: '100%', maxWidth: '18rem' }} />;
}

export function ConversationComposer({ composerRef, reply, onCancelReply, peerName, onTyping, onSend }: {
  composerRef: React.Ref<HTMLDivElement>;
  reply: DisplayMessage | null;
  onCancelReply: () => void;
  peerName?: string;
  onTyping: () => void;
  onSend: (value: string, replyToId?: string, file?: File, viewOnce?: ViewOnce) => Promise<{ ok: boolean }>;
}) {
  const showToast = useToast();
  const fileInput = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const category = file ? mediaCategory(file.type) : undefined;
  const isVisualMedia = category === 'image' || category === 'video';
  const pendingFile = isVisualMedia ? null : file;
  const recorder = useVoiceRecorder(setFile, (body) => showToast({ body }));
  const isRecording = recorder.phase !== 'idle';
  const canSend = !!value.trim() || !!pendingFile;
  const sendLabel = pendingFile ? (category === 'audio' ? 'Send audio' : 'Send file') : 'Send message';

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
    setUploading(true);
    try {
      const result = await onSend(text, replyToId, attachment, viewOnce);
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
                <IconButton label="Cancel recording" variant="ghost" icon={<CloseIcon />} onClick={recorder.cancel} />
              </>
            ) : (
              <>
                <ChatComposerInput
                  value={value}
                  onChange={(text) => {
                    setValue(text);
                    if (text.trim()) onTyping();
                  }}
                  onSubmit={(text) => void submit(text, pendingFile)}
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
            label={isRecording ? 'Stop recording' : canSend || uploading ? sendLabel : 'Record voice message'}
            variant="primary"
            icon={isRecording ? <Icon icon="stop" /> : canSend || uploading ? <SendIcon /> : <MicIcon />}
            isLoading={uploading || recorder.phase === 'requesting' || recorder.phase === 'finishing'}
            style={{ borderRadius: 'var(--radius-full)', width: 'var(--spacing-10)', height: 'var(--spacing-10)', flexShrink: 0 }}
            onClick={() => {
              if (isRecording) recorder.stop();
              else if (canSend) void submit(value, pendingFile);
              else void recorder.start();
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
