import { useEffect, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Text } from '@astryxdesign/core/Text';
import { formatFileSize, mediaCategory, type MediaPayload } from '@relayview/shared/payload';
import { loadDecryptedMediaUrl } from '../lib/media-cache.ts';
import { DownloadIcon, FileIcon } from './Icons.tsx';
import { ViewOnceAttachment } from './ViewOnceAttachment.tsx';

/**
 * Downloads an opaque ciphertext blob from the server, verifies SHA-256 and
 * decrypts it in-browser with the per-file AES-GCM-256 key, then renders
 * images, videos, audio, or downloadable files inline.
 */
export function MediaAttachment({ payload, isOutgoing }: { payload: MediaPayload; isOutgoing: boolean }) {
  return payload.viewOnce
    ? <ViewOnceAttachment key={payload.mediaId} payload={payload} isOutgoing={isOutgoing} />
    : <RegularMediaAttachment payload={payload} />;
}

function RegularMediaAttachment({ payload }: { payload: MediaPayload }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    void loadDecryptedMediaUrl(payload).then((resolved) => {
      if (cancelled) return;
      if (resolved) setUrl(resolved);
      else setFailed(true);
    });
    return () => {
      cancelled = true;
    };
  }, [payload]);

  function triggerDownload() {
    if (!url) return;
    const a = document.createElement('a');
    a.href = url;
    a.download = payload.fileName || 'download';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  const category = mediaCategory(payload.mimeType);

  return (
    <VStack gap={2} hAlign="start" width="100%">
      {failed ? (
        <Text type="supporting" size="sm">
          Could not decrypt attachment ({payload.fileName})
        </Text>
      ) : !url ? (
        <HStack gap={2} align="center" padding={2}>
          <Spinner size="sm" label="Decrypting attachment…" />
          <Text type="supporting" size="sm">
            {payload.fileName}
          </Text>
        </HStack>
      ) : category === 'image' ? (
        <>
          <img
            src={url}
            alt={payload.caption || payload.fileName}
            onClick={() => setLightboxOpen(true)}
            style={{
              maxWidth: '280px',
              maxHeight: '280px',
              width: '100%',
              objectFit: 'cover',
              borderRadius: 'var(--radius-md, 8px)',
              cursor: 'pointer',
              display: 'block',
            }}
          />
          <Dialog isOpen={lightboxOpen} onOpenChange={setLightboxOpen} width="min(92vw, 820px)">
            <VStack gap={3} hAlign="center">
              <DialogHeader title={payload.fileName} />
              <img
                src={url}
                alt={payload.caption || payload.fileName}
                style={{
                  maxWidth: '100%',
                  maxHeight: '65dvh',
                  objectFit: 'contain',
                  borderRadius: 'var(--radius-md, 8px)',
                }}
              />
              {payload.caption && <Text>{payload.caption}</Text>}
              <HStack gap={2} justify="end" width="100%">
                <Button variant="secondary" label="Close" onClick={() => setLightboxOpen(false)} />
                <Button variant="primary" label="Download" onClick={triggerDownload} />
              </HStack>
            </VStack>
          </Dialog>
        </>
      ) : category === 'video' ? (
        <video
          src={url}
          controls
          playsInline
          style={{
            maxWidth: '300px',
            maxHeight: '260px',
            width: '100%',
            borderRadius: 'var(--radius-md, 8px)',
            display: 'block',
          }}
        />
      ) : category === 'audio' ? (
        <audio src={url} controls style={{ maxWidth: '280px', width: '100%' }} />
      ) : (
        <HStack
          gap={3}
          align="center"
          padding={2}
          width="100%"
          style={{
            border: '1px solid var(--color-border-subtle, var(--color-border))',
            borderRadius: 'var(--radius-md, 8px)',
            minWidth: '210px',
          }}
        >
          <FileIcon />
          <VStack gap={0} hAlign="start" style={{ flex: 1, minWidth: 0 }}>
            <Text size="sm" style={{ wordBreak: 'break-word' }}>
              {payload.fileName}
            </Text>
            <Text type="supporting" size="sm">
              {formatFileSize(payload.size)}
            </Text>
          </VStack>
          <Button
            variant="ghost"
            size="sm"
            label="Save"
            icon={<DownloadIcon />}
            onClick={triggerDownload}
          />
        </HStack>
      )}
      {payload.caption && <Text>{payload.caption}</Text>}
    </VStack>
  );
}
