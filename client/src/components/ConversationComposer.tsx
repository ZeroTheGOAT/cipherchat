import { useRef, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { ChatComposer } from '@astryxdesign/core/Chat';
import { IconButton } from '@astryxdesign/core/IconButton';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Text } from '@astryxdesign/core/Text';
import { useToast } from '@astryxdesign/core/Toast';
import { formatFileSize, mediaCategory, type ViewOnce } from '@relayview/shared/payload';
import { MAX_MEDIA_BYTES } from '@relayview/shared/types';
import type { DisplayMessage } from '../lib/controller.ts';
import { CloseIcon, PaperclipIcon } from './Icons.tsx';
import { MediaSendPreview } from './MediaSendPreview.tsx';
import { ReplyDraft } from './ReplyMessage.tsx';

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

  async function submit(text: string, attachment: File | null, viewOnce?: ViewOnce) {
    if (uploading || (!attachment && !text.trim())) return;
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
      <ChatComposer
        ref={composerRef}
        value={value}
        onChange={(text) => {
          setValue(text);
          if (text.trim()) onTyping();
        }}
        onSubmit={(text) => void submit(text, pendingFile)}
        placeholder={pendingFile ? 'Add a caption…' : 'Message'}
        isDisabled={uploading}
        drawer={pendingFile || reply ? (
          <VStack gap={2} width="100%">
            {reply && <ReplyDraft message={reply} peerName={peerName} onCancel={onCancelReply} />}
            {pendingFile && (
              <HStack gap={2} align="center" padding={2} width="100%">
                <VStack gap={0} style={{ flex: 1, minWidth: 0 }}>
                  <Text size="sm" display="block" maxLines={1}>{pendingFile.name}</Text>
                  <Text type="supporting" size="sm">{formatFileSize(pendingFile.size)}</Text>
                </VStack>
                <Button variant="primary" size="sm" label="Send file" onClick={() => void submit(value, pendingFile)} />
                <IconButton label="Remove attachment" variant="ghost" size="sm" icon={<CloseIcon />} onClick={() => setFile(null)} />
              </HStack>
            )}
          </VStack>
        ) : undefined}
        sendActions={(
          <IconButton
            label="Attach photo, video or file"
            variant="ghost"
            size="sm"
            icon={<PaperclipIcon />}
            onClick={() => fileInput.current?.click()}
          />
        )}
      />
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
