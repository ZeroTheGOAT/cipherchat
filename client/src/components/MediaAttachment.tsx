import { useEffect, useRef, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Text } from '@astryxdesign/core/Text';
import { formatFileSize, mediaCategory, type MediaPayload } from '@relayview/shared/payload';
import { controller, useAppState } from '../state/app.tsx';
import { loadDecryptedMedia, type AudioSummary } from '../lib/media-cache.ts';
import { AudioMessagePlayer } from './AudioMessagePlayer.tsx';
import { DownloadIcon, EyeIcon, EyeOffIcon, FileIcon } from './Icons.tsx';
import { fullMediaStyle, MediaFullscreen } from './MediaFullscreen.tsx';
import { ViewOnceAttachment } from './ViewOnceAttachment.tsx';

/**
 * Downloads an opaque ciphertext blob from the server, verifies SHA-256 and
 * decrypts it in-browser with the per-file AES-GCM-256 key, then renders
 * images, videos, audio, or downloadable files inline.
 */
export function MediaAttachment({ payload, isOutgoing, senderName }: {
  payload: MediaPayload;
  isOutgoing: boolean;
  senderName: string;
}) {
  return payload.viewOnce
    ? <ViewOnceAttachment key={payload.mediaId} payload={payload} isOutgoing={isOutgoing} />
    : <RegularMediaAttachment key={payload.mediaId} payload={payload} isOutgoing={isOutgoing} senderName={senderName} />;
}

function RegularMediaAttachment({ payload, isOutgoing, senderName }: {
  payload: MediaPayload;
  isOutgoing: boolean;
  senderName: string;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const state = useAppState();
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const shouldBlurDefault =
    mediaCategory(payload.mimeType) === 'image' &&
    (payload.sensitive === true || (!isOutgoing && (state.user?.autoBlurImages ?? true)));
  const [revealed, setRevealed] = useState(!shouldBlurDefault);
  const [audio, setAudio] = useState<AudioSummary>();
  const [listened, setListened] = useState(false);
  const playbackReported = useRef(false);
  const category = mediaCategory(payload.mimeType);

  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    void loadDecryptedMedia(payload).then(async (media) => {
      if (cancelled) return;
      if (!media) {
        setFailed(true);
        return;
      }
      setUrl(media.url);
      if (media.audio) {
        const summary = await media.audio;
        if (!cancelled) setAudio(summary);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [payload]);

  useEffect(() => {
    if (category === 'audio') return controller.watchMediaReceipt(payload.mediaId, 'listen', () => setListened(true));
  }, [category, payload.mediaId]);

  function recordPlayback() {
    if (playbackReported.current) return;
    playbackReported.current = true;
    setListened(true);
    controller.recordMediaListen(payload.mediaId);
  }

  function triggerDownload() {
    if (!url) return;
    const a = document.createElement('a');
    a.href = url;
    a.download = payload.fileName || 'download';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  const isVisual = category === 'image' || category === 'video';

  return (
    <VStack gap={1} hAlign="start" width="100%" style={{ minWidth: 0 }}>
      {failed ? (
        <Text type="supporting" size="sm" style={{ overflowWrap: 'anywhere' }}>
          Could not decrypt attachment ({payload.fileName})
        </Text>
      ) : !url ? (
        <HStack gap={2} align="center" padding={2}>
          <Spinner size="sm" label="Decrypting attachment…" />
          <Text type="supporting" size="sm" display="block" maxLines={1}>
            {payload.fileName}
          </Text>
        </HStack>
      ) : category === 'image' ? (
        <>
          <VStack
            as="button"
            aria-label={`Open photo: ${payload.fileName}`}
            aria-haspopup="dialog"
            data-media-preview
            gap={0}
            width="100%"
            hAlign="center"
            vAlign="center"
            onClick={() => setLightboxOpen(true)}
            style={{
              padding: 0,
              border: 0,
              borderRadius: 'var(--radius-chat)',
              overflow: 'hidden',
              background: 'transparent',
              cursor: 'zoom-in',
            }}
          >
            <img
              src={url}
              alt={payload.caption || payload.fileName}
              draggable={false}
              style={{
                width: '100%',
                maxHeight: '20rem',
                objectFit: 'cover',
                display: 'block',
              }}
            />
          </VStack>
          {lightboxOpen && (
            <MediaFullscreen
              title="Photo"
              onClose={() => setLightboxOpen(false)}
              actions={<Button variant="ghost" label="Download" icon={<DownloadIcon />} onClick={triggerDownload} />}
              footer={payload.caption && <Text maxLines={3} hasTruncateTooltip={false}>{payload.caption}</Text>}
            >
              <img
                src={url}
                alt={payload.caption || payload.fileName}
                draggable={false}
                style={fullMediaStyle}
              />
            </MediaFullscreen>
          )}
        </>
      ) : category === 'video' ? (
        <video
          src={url}
          controls
          playsInline
          preload="metadata"
          aria-label={payload.caption || payload.fileName}
          style={{
            maxHeight: '20rem',
            width: '100%',
            borderRadius: 'var(--radius-chat)',
            display: 'block',
          }}
        />
      ) : category === 'audio' ? (
        <AudioMessagePlayer
          url={url}
          durationSeconds={audio?.durationSeconds ?? payload.durationSeconds}
          voice={{ senderName, listened, waveform: audio?.waveform, onPlayback: isOutgoing ? undefined : recordPlayback }}
        />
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
              {(payload.fileName.includes('.') ? payload.fileName.split('.').pop()?.toUpperCase() : 'FILE') || 'FILE'} · {formatFileSize(payload.size)}
            </Text>
          </VStack>
          {(payload.mimeType === 'application/pdf' || payload.mimeType.startsWith('text/')) && (
            <Button
              variant="ghost"
              size="sm"
              label="Preview"
              onClick={() => window.open(url, '_blank', 'noopener,noreferrer')}
            />
          )}
          <Button
            variant="ghost"
            size="sm"
            label="Save"
            icon={<DownloadIcon />}
            onClick={triggerDownload}
          />
        </HStack>
      )}
      {payload.caption && (
        <Text
          dir="auto"
          style={{
            paddingInline: isVisual ? 'var(--spacing-2)' : undefined,
            whiteSpace: 'pre-wrap',
            overflowWrap: 'anywhere',
          }}
        >
          {payload.caption}
        </Text>
      )}
    </VStack>
  );
}
