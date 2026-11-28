import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { VStack } from '@astryxdesign/core/Layout';
import { ProgressBar } from '@astryxdesign/core/ProgressBar';
import { Text } from '@astryxdesign/core/Text';
import { type MediaPayload } from '@relayview/shared/payload';
import { api } from '../lib/api.ts';
import { decryptMediaUrl } from '../lib/media-cache.ts';
import { fullMediaStyle, MediaFullscreen } from './MediaFullscreen.tsx';

function PhotoTimer({ seconds, startedAt, onExpire }: { seconds: number; startedAt?: number; onExpire: () => void }) {
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    if (startedAt === undefined) return;
    const update = () => setElapsed(Math.min(seconds, (performance.now() - startedAt) / 1000));
    update();
    const interval = window.setInterval(update, 50);
    const timeout = window.setTimeout(onExpire, seconds * 1000 - (performance.now() - startedAt));
    return () => {
      window.clearInterval(interval);
      window.clearTimeout(timeout);
    };
  }, [onExpire, seconds, startedAt]);

  return (
    <ProgressBar
      label="Photo viewing time"
      isLabelHidden
      hasValueLabel
      max={seconds}
      value={elapsed}
      formatValueLabel={(value, max) => `${Math.ceil(max - value)}s left`}
    />
  );
}

export function ViewOnceAttachment({ payload, isOutgoing }: { payload: MediaPayload; isOutgoing: boolean }) {
  const [opened, setOpened] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [url, setUrl] = useState<string>();
  const [photoStartedAt, setPhotoStartedAt] = useState<number>();
  const mounted = useRef(false);
  const pending = useRef(false);
  const objectUrl = useRef<string | undefined>(undefined);
  const photoSeconds = typeof payload.viewOnce === 'number' ? payload.viewOnce : undefined;
  const title = photoSeconds ? 'View-once photo' : 'View-once video';

  const close = useCallback(() => {
    if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
    objectUrl.current = undefined;
    setUrl(undefined);
    setPhotoStartedAt(undefined);
  }, []);

  useEffect(() => {
    mounted.current = true;
    let cancelled = false;
    if (!isOutgoing) {
      void api.mediaViewStatus(payload.mediaId).then((result) => {
        if (!cancelled && result.ok && result.data.opened) setOpened(true);
      });
    }
    return () => {
      cancelled = true;
      mounted.current = false;
      if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
      objectUrl.current = undefined;
    };
  }, [isOutgoing, payload.mediaId]);

  useEffect(() => {
    if (!url) return;
    const hide = () => { if (document.hidden) close(); };
    document.addEventListener('visibilitychange', hide);
    return () => document.removeEventListener('visibilitychange', hide);
  }, [url, close]);

  async function open() {
    if (pending.current || opened) return;
    pending.current = true;
    setBusy(true);
    setFailed(false);
    try {
      const result = await api.downloadMedia(payload.mediaId, true);
      if (!mounted.current) return;
      if (!result.ok) {
        if (result.status === 410) setOpened(true);
        else setFailed(true);
        return;
      }
      setOpened(true);
      const decryptedUrl = await decryptMediaUrl(payload, result.data);
      if (!mounted.current || document.hidden) {
        URL.revokeObjectURL(decryptedUrl);
        return;
      }
      objectUrl.current = decryptedUrl;
      setUrl(decryptedUrl);
    } catch {
      if (mounted.current) setFailed(true);
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  function playbackError() {
    setFailed(true);
    close();
  }

  return (
    <VStack gap={2} hAlign="start">
      {isOutgoing || opened ? (
        <Text size="sm">{isOutgoing ? `${title} sent` : `${title} opened`}</Text>
      ) : (
        <Button variant="secondary" size="sm" label={`Open ${photoSeconds ? 'photo' : 'video'} once`} isLoading={busy} onClick={() => void open()} />
      )}
      {failed && <Text type="supporting" size="sm">Could not display this attachment.</Text>}
      {payload.caption && <Text>{payload.caption}</Text>}
      {url && (
        <MediaFullscreen
          title={title}
          onClose={close}
          isPrivate
          progress={photoSeconds && <PhotoTimer seconds={photoSeconds} startedAt={photoStartedAt} onExpire={close} />}
          footer={payload.caption && <Text maxLines={3} hasTruncateTooltip={false}>{payload.caption}</Text>}
        >
          {photoSeconds ? (
            <img
              src={url}
              alt={payload.caption || title}
              draggable={false}
              onLoad={() => setPhotoStartedAt((previous) => previous ?? performance.now())}
              onError={playbackError}
              style={{ ...fullMediaStyle, pointerEvents: 'none' }}
            />
          ) : (
            <video
              src={url}
              controls
              playsInline
              controlsList="nodownload nofullscreen noremoteplayback"
              disablePictureInPicture
              disableRemotePlayback
              onEnded={close}
              onError={playbackError}
              style={fullMediaStyle}
            />
          )}
        </MediaFullscreen>
      )}
    </VStack>
  );
}
