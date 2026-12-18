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
          <div
            style={{
              position: 'relative',
              width: '100%',
              borderRadius: 'var(--radius-chat)',
              overflow: 'hidden',
            }}
          >
            <VStack
              as="button"
              aria-label={revealed ? `Open photo: ${payload.fileName}` : `Reveal blurred photo: ${payload.fileName}`}
              aria-haspopup={revealed ? 'dialog' : undefined}
              data-media-preview
              gap={0}
              width="100%"
              hAlign="center"
              vAlign="center"
              onClick={() => (revealed ? setLightboxOpen(true) : setRevealed(true))}
              style={{
                padding: 0,
                border: 0,
                borderRadius: 'var(--radius-chat)',
                overflow: 'hidden',
                background: 'transparent',
                cursor: revealed ? 'zoom-in' : 'pointer',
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
                  filter: revealed ? undefined : 'blur(22px)',
                  transform: revealed ? undefined : 'scale(1.08)',
                  transition: 'filter 0.2s ease, transform 0.2s ease',
                }}
              />
            </VStack>
            {!revealed && (
              <div
                onClick={() => setRevealed(true)}
                style={{
                  position: 'absolute',
                  inset: 0,
                  background: 'rgba(17, 17, 17, 0.55)',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '8px',
                  padding: '12px',
                  cursor: 'pointer',
                  color: '#ffffff',
                }}
              >
                <EyeOffIcon width={20} height={20} />
                <span style={{ fontSize: '0.82rem', fontWeight: 600 }}>
                  {payload.sensitive ? 'Sensitive content' : 'Hidden photo'}
                </span>
                <span
                  style={{
                    fontSize: '0.75rem',
                    padding: '4px 10px',
                    borderRadius: '999px',
                    background: 'rgba(255, 255, 255, 0.16)',
                    border: '1px solid rgba(255, 255, 255, 0.28)',
                  }}
                >
                  Tap to reveal
                </span>
              </div>
            )}
            {revealed && shouldBlurDefault && (
              <button
                type="button"
                aria-label="Blur photo again"
                onClick={(e) => {
                  e.stopPropagation();
                  setRevealed(false);
                }}
                style={{
                  position: 'absolute',
                  top: '8px',
                  right: '8px',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '4px',
                  padding: '4px 8px',
                  borderRadius: '999px',
                  border: '1px solid rgba(255, 255, 255, 0.22)',
                  background: 'rgba(17, 17, 17, 0.65)',
                  color: '#ffffff',
                  fontSize: '0.72rem',
                  cursor: 'pointer',
                }}
              >
                <EyeIcon width={12} height={12} />
                <span>Hide</span>
              </button>
            )}
          </div>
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
            border: '1px solid var(--color-border)',
            borderRadius: 'var(--radius-md, 8px)',
            minWidth: '210px',
            maxWidth: '100%',
          }}
        >
          <FileIcon />
          <VStack gap={0} hAlign="start" style={{ flex: '1 1 auto', minWidth: '6rem' }}>
            <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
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
              style={{ flexShrink: 0 }}
              onClick={() => window.open(url, '_blank', 'noopener,noreferrer')}
            />
          )}
          <Button
            variant="ghost"
            size="sm"
            label="Save"
            icon={<DownloadIcon />}
            style={{ flexShrink: 0 }}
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
