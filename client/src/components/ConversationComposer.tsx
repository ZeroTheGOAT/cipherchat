import { useEffect, useRef, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { ChatComposer } from '@astryxdesign/core/Chat';
import { IconButton } from '@astryxdesign/core/IconButton';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Selector } from '@astryxdesign/core/Selector';
import { Text } from '@astryxdesign/core/Text';
import { useToast } from '@astryxdesign/core/Toast';
import { formatFileSize, mediaCategory, PHOTO_VIEW_SECONDS, type ViewOnce } from '@relayview/shared/payload';
import { MAX_MEDIA_BYTES } from '@relayview/shared/types';
import type { DisplayMessage } from '../lib/controller.ts';
import { CloseIcon, PaperclipIcon } from './Icons.tsx';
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
  const [imageUrl, setImageUrl] = useState<string>();
  const [viewOnce, setViewOnce] = useState<ViewOnce>();
  const [uploading, setUploading] = useState(false);
  const category = file ? mediaCategory(file.type) : undefined;

  useEffect(() => {
    if (!file || !file.type.startsWith('image/')) {
      setImageUrl(undefined);
      return;
    }
    const url = URL.createObjectURL(file);
    setImageUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  async function submit(text: string) {
    if (uploading || (!file && !text.trim())) return;
    const replyToId = reply?.messageId;
    setValue('');
    onCancelReply();
    if (!file) {
      await onSend(text, replyToId);
      return;
    }
    setFile(null);
    setViewOnce(undefined);
    setUploading(true);
    try {
      const result = await onSend(text, replyToId, file, viewOnce);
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
          setViewOnce(undefined);
        }}
      />
      <ChatComposer
        ref={composerRef}
        value={value}
        onChange={(text) => {
          setValue(text);
          if (text.trim()) onTyping();
        }}
        onSubmit={(text) => void submit(text)}
        placeholder={file ? 'Add a caption…' : 'Message'}
        isDisabled={uploading}
        drawer={file || reply ? (
          <VStack gap={2} width="100%">
            {reply && <ReplyDraft message={reply} peerName={peerName} onCancel={onCancelReply} />}
            {file && (
              <VStack gap={2} padding={2} width="100%">
                <HStack gap={2} align="center" width="100%">
                  {imageUrl && (
                    <img src={imageUrl} alt="" style={{ width: '2.5rem', height: '2.5rem', objectFit: 'cover', borderRadius: 'var(--radius-sm)' }} />
                  )}
                  <VStack gap={0} style={{ flex: 1, minWidth: 0 }}>
                    <Text size="sm" display="block" maxLines={1}>{file.name}</Text>
                    <Text type="supporting" size="sm">{formatFileSize(file.size)}</Text>
                  </VStack>
                  <Button variant="primary" size="sm" label="Send file" onClick={() => void submit(value)} />
                  <IconButton
                    label="Remove attachment"
                    variant="ghost"
                    size="sm"
                    icon={<CloseIcon />}
                    onClick={() => { setFile(null); setViewOnce(undefined); }}
                  />
                </HStack>
                {(category === 'image' || category === 'video') && (
                  <Selector
                    label="Media visibility"
                    isLabelHidden
                    size="sm"
                    value={String(viewOnce ?? 'keep')}
                    options={[
                      { value: 'keep', label: 'Keep in chat' },
                      ...(category === 'image' ? PHOTO_VIEW_SECONDS.map((seconds) => ({
                        value: String(seconds), label: `View once · ${seconds} seconds`,
                      })) : [{ value: 'true', label: 'View once' }]),
                    ]}
                    onChange={(next) => setViewOnce(next === 'true' ? true : PHOTO_VIEW_SECONDS.find((seconds) => String(seconds) === next))}
                  />
                )}
              </VStack>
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
    </>
  );
}
