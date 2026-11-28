import { useEffect, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Selector } from '@astryxdesign/core/Selector';
import { TextInput } from '@astryxdesign/core/TextInput';
import { PHOTO_VIEW_SECONDS, type ViewOnce } from '@relayview/shared/payload';
import { fullMediaStyle, MediaFullscreen } from './MediaFullscreen.tsx';

export function MediaSendPreview({ file, isPhoto, initialCaption, onClose, onSend }: {
  file: File;
  isPhoto: boolean;
  initialCaption: string;
  onClose: () => void;
  onSend: (caption: string, viewOnce?: ViewOnce) => void;
}) {
  const [url, setUrl] = useState<string>();
  const [caption, setCaption] = useState(initialCaption);
  const [viewOnce, setViewOnce] = useState<ViewOnce>();
  const mediaName = isPhoto ? 'photo' : 'video';

  useEffect(() => {
    const localUrl = URL.createObjectURL(file);
    setUrl(localUrl);
    return () => URL.revokeObjectURL(localUrl);
  }, [file]);

  return (
    <MediaFullscreen
      title={`Preview ${mediaName}`}
      onClose={onClose}
      footer={(
        <VStack gap={3} width="100%" maxWidth="40rem">
          <TextInput label="Caption" isLabelHidden placeholder="Add a caption…" value={caption} onChange={setCaption} />
          <HStack gap={3} align="center" width="100%">
            <VStack gap={0} style={{ flex: 1, minWidth: 0 }}>
              <Selector
                label="Media visibility"
                isLabelHidden
                placement="above"
                width="100%"
                value={String(viewOnce ?? 'keep')}
                options={[
                  { value: 'keep', label: 'Keep in chat' },
                  ...(isPhoto ? PHOTO_VIEW_SECONDS.map((seconds) => ({
                    value: String(seconds), label: `View once · ${seconds} seconds`,
                  })) : [{ value: 'true', label: 'View once' }]),
                ]}
                onChange={(next) => setViewOnce(next === 'true' ? true : PHOTO_VIEW_SECONDS.find((seconds) => String(seconds) === next))}
              />
            </VStack>
            <Button variant="primary" label={`Send ${mediaName}`} onClick={() => onSend(caption, viewOnce)} />
          </HStack>
        </VStack>
      )}
    >
      {url && (isPhoto
        ? <img src={url} alt="Photo preview" draggable={false} style={fullMediaStyle} />
        : <video src={url} controls playsInline style={fullMediaStyle} />)}
    </MediaFullscreen>
  );
}
