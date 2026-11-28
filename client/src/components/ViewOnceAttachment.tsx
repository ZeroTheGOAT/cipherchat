import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { VStack } from '@astryxdesign/core/Layout';
import { Text } from '@astryxdesign/core/Text';
import { type MediaPayload } from '@relayview/shared/payload';
import { api } from '../lib/api.ts';
import { decryptMediaUrl } from '../lib/media-cache.ts';

export function ViewOnceAttachment({ payload, isOutgoing }: { payload: MediaPayload; isOutgoing: boolean }) {
  const [opened, setOpened] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [url, setUrl] = useState<string>();
  const [deadline, setDeadline] = useState<number>();
  const [remaining, setRemaining] = useState<number>();
  const mounted = useRef(false);
  const pending = useRef(false);
  const objectUrl = useRef<string | undefined>(undefined);
  const isPhoto = typeof payload.viewOnce === 'number';
  const title = isPhoto ? 'View-once photo' : 'View-once video';

  const close = useCallback(() => {
    if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
    objectUrl.current = undefined;
    setUrl(undefined);
    setDeadline(undefined);
    setRemaining(undefined);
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

  useEffect(() => {
    if (!deadline) return;
    const update = () => {
      const seconds = Math.ceil((deadline - Date.now()) / 1000);
      if (seconds <= 0) close();
      else setRemaining(seconds);
    };
    update();
    const timeout = window.setTimeout(close, Math.max(0, deadline - Date.now()));
    const interval = window.setInterval(update, 250);
    return () => {
      window.clearTimeout(timeout);
      window.clearInterval(interval);
    };
  }, [deadline, close]);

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
        <Button variant="secondary" size="sm" label={`Open ${isPhoto ? 'photo' : 'video'} once`} isLoading={busy} onClick={() => void open()} />
      )}
      {failed && <Text type="supporting" size="sm">Could not display this attachment.</Text>}
      {payload.caption && <Text>{payload.caption}</Text>}
      {url && (
        <Dialog isOpen onOpenChange={(visible) => { if (!visible) close(); }} width="min(92vw, 820px)">
          <VStack gap={3} hAlign="center" onContextMenu={(event) => event.preventDefault()}>
            <DialogHeader title={title} />
            {remaining !== undefined && <Text size="sm">{remaining} seconds remaining</Text>}
            {isPhoto ? (
              <img
                src={url}
                alt={payload.caption || 'View-once photo'}
                draggable={false}
                onLoad={() => setDeadline(Date.now() + Number(payload.viewOnce) * 1000)}
                onError={playbackError}
                style={{ maxWidth: '100%', maxHeight: '65dvh', objectFit: 'contain', pointerEvents: 'none' }}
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
                style={{ maxWidth: '100%', maxHeight: '65dvh' }}
              />
            )}
            <Button variant="secondary" label="Close" onClick={close} />
          </VStack>
        </Dialog>
      )}
    </VStack>
  );
}
