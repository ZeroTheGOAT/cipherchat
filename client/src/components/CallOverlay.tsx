import { useEffect, useRef, useState } from 'react';
import { Avatar } from '@astryxdesign/core/Avatar';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { IconButton } from '@astryxdesign/core/IconButton';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Text } from '@astryxdesign/core/Text';
import { useToast } from '@astryxdesign/core/Toast';
import { controller, useAppState } from '../state/app.tsx';
import { MicIcon, MicOffIcon, PhoneIcon, PhoneOffIcon, VideoIcon, VideoOffIcon } from './Icons.tsx';

function formatElapsed(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/**
 * Global WebRTC Voice & Video Call overlay (DTLS-SRTP encrypted peer-to-peer).
 * Renders for incoming rings, outgoing calls, and active sessions.
 */
export function CallOverlay() {
  const { call } = useAppState();
  const showToast = useToast();
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    if (call.error) {
      showToast({ body: call.error });
      controller.clearCallError();
    }
  }, [call.error, showToast]);

  useEffect(() => {
    if (localVideoRef.current && call.localStream) {
      localVideoRef.current.srcObject = call.localStream;
    }
  }, [call.localStream, call.phase]);

  useEffect(() => {
    if (remoteVideoRef.current && call.remoteStream) {
      remoteVideoRef.current.srcObject = call.remoteStream;
    }
    if (remoteAudioRef.current && call.remoteStream) {
      remoteAudioRef.current.srcObject = call.remoteStream;
    }
  }, [call.remoteStream, call.phase]);

  useEffect(() => {
    if (call.phase !== 'connected' || !call.startedAt) {
      setElapsed(0);
      return;
    }
    const tick = () => setElapsed(Math.max(0, Math.floor((Date.now() - call.startedAt!) / 1000)));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [call.phase, call.startedAt]);

  if (call.phase === 'idle') return null;

  const isVideo = call.kind === 'video';
  const statusLabel =
    call.phase === 'incoming'
      ? isVideo
        ? 'Incoming video call…'
        : 'Incoming voice call…'
      : call.phase === 'outgoing'
        ? 'Calling…'
        : call.phase === 'connecting'
          ? 'Connecting…'
          : formatElapsed(elapsed);

  return (
    <Dialog
      isOpen
      onOpenChange={() => {}}
      purpose="required"
      width={isVideo && call.phase !== 'incoming' ? 640 : 380}
    >
      <VStack gap={4} hAlign="center" width="100%">
        <DialogHeader title={call.peerUsername ?? 'Call'} />

        {/* Hidden audio sink ensures voice plays even in voice-only calls */}
        <audio ref={remoteAudioRef} autoPlay playsInline />

        {call.phase === 'incoming' ? (
          <VStack gap={4} hAlign="center" padding={3} width="100%">
            <Avatar name={call.peerUsername ?? '?'} size="xl" />
            <Text type="supporting">{statusLabel}</Text>
            <HStack gap={3} justify="center" width="100%">
              <Button
                variant="destructive"
                label="Decline"
                icon={<PhoneOffIcon />}
                onClick={() => controller.rejectCall()}
              />
              <Button
                variant="primary"
                label="Accept"
                icon={isVideo ? <VideoIcon /> : <PhoneIcon />}
                onClick={() => void controller.acceptCall()}
              />
            </HStack>
          </VStack>
        ) : (
          <VStack gap={4} hAlign="center" width="100%">
            {isVideo ? (
              <VStack gap={2} width="100%" hAlign="center" style={{ position: 'relative' }}>
                <video
                  ref={remoteVideoRef}
                  autoPlay
                  playsInline
                  style={{
                    width: '100%',
                    maxHeight: '360px',
                    borderRadius: 'var(--radius-md, 10px)',
                    backgroundColor: 'var(--color-background-body)',
                    objectFit: 'cover',
                  }}
                />
                <video
                  ref={localVideoRef}
                  autoPlay
                  playsInline
                  muted
                  style={{
                    position: 'absolute',
                    bottom: 12,
                    right: 12,
                    width: 120,
                    height: 90,
                    borderRadius: 'var(--radius-sm, 6px)',
                    backgroundColor: 'var(--color-background-surface)',
                    objectFit: 'cover',
                    border: '2px solid var(--color-border)',
                  }}
                />
              </VStack>
            ) : (
              <VStack gap={3} hAlign="center" padding={4}>
                <Avatar name={call.peerUsername ?? '?'} size="xl" />
              </VStack>
            )}

            <Text type="supporting">{statusLabel}</Text>
            {call.error && <Banner status="error" title={call.error} />}

            <HStack gap={3} justify="center" width="100%">
              <IconButton
                label={call.muted ? 'Unmute microphone' : 'Mute microphone'}
                variant={call.muted ? 'destructive' : 'secondary'}
                icon={call.muted ? <MicOffIcon /> : <MicIcon />}
                onClick={() => controller.toggleCallMute()}
              />
              {isVideo && (
                <IconButton
                  label={call.cameraOff ? 'Turn camera on' : 'Turn camera off'}
                  variant={call.cameraOff ? 'destructive' : 'secondary'}
                  icon={call.cameraOff ? <VideoOffIcon /> : <VideoIcon />}
                  onClick={() => controller.toggleCallCamera()}
                />
              )}
              <IconButton
                label="End call"
                variant="destructive"
                icon={<PhoneOffIcon />}
                onClick={() => controller.endCall()}
              />
            </HStack>
          </VStack>
        )}
      </VStack>
    </Dialog>
  );
}
