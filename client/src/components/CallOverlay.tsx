import { useEffect, useRef, useState } from 'react';
import { useToast } from '@astryxdesign/core/Toast';
import { controller, useAppState } from '../state/app.tsx';
import {
  ChevronDownIcon,
  LockIcon,
  MicIcon,
  MicOffIcon,
  PhoneIcon,
  PhoneOffIcon,
  SpeakerIcon,
  SwitchCameraIcon,
  VideoIcon,
  VideoOffIcon,
} from './Icons.tsx';

function formatElapsed(seconds: number): string {
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/**
 * Full-screen WhatsApp-style Voice & Video Call overlay (DTLS-SRTP encrypted peer-to-peer).
 * Supports incoming, outgoing/ringing, connecting, active, and minimized pill modes.
 */
export function CallOverlay() {
  const { call } = useAppState();
  const showToast = useToast();
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [minimized, setMinimized] = useState(false);
  const [speakerBoost, setSpeakerBoost] = useState(true);

  useEffect(() => {
    if (call.error) {
      showToast({ body: call.error });
      controller.clearCallError();
    }
  }, [call.error, showToast]);

  // Always start full-screen when a new call begins or arrives
  useEffect(() => {
    if (call.phase === 'idle' || call.phase === 'incoming' || call.phase === 'outgoing') {
      setMinimized(false);
    }
  }, [call.phase, call.callId]);

  // Attach local camera preview stream
  useEffect(() => {
    const el = localVideoRef.current;
    if (!el) return;
    if (call.localStream) {
      el.srcObject = call.localStream;
      void el.play().catch(() => {});
    } else {
      el.srcObject = null;
    }
  }, [call.localStream, call.phase, minimized, call.cameraOff]);

  // Attach remote audio & video streams and explicitly invoke .play() for mobile browsers
  useEffect(() => {
    const videoEl = remoteVideoRef.current;
    const audioEl = remoteAudioRef.current;
    if (videoEl) {
      if (call.remoteStream) {
        videoEl.srcObject = call.remoteStream;
        void videoEl.play().catch(() => {});
      } else {
        videoEl.srcObject = null;
      }
    }
    if (audioEl) {
      if (call.remoteStream) {
        audioEl.srcObject = call.remoteStream;
        audioEl.muted = false;
        void audioEl.play().catch(() => {});
      } else {
        audioEl.srcObject = null;
      }
    }
  }, [call.remoteStream, call.remoteStreamVersion, call.phase, minimized]);

  // Live MM:SS call timer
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
  const isRingingOrCalling = call.phase === 'outgoing' || call.phase === 'ringing' || call.phase === 'incoming';
  const peerName = call.peerUsername ?? 'Contact';
  const statusLabel =
    call.phase === 'incoming'
      ? isVideo
        ? 'Incoming video call'
        : 'Incoming voice call'
      : call.phase === 'outgoing'
        ? 'Calling…'
        : call.phase === 'ringing'
          ? 'Ringing…'
          : call.phase === 'connecting'
            ? 'Connecting…'
            : formatElapsed(elapsed);

  // Compact minimized floating top banner (default is full-screen)
  if (minimized && call.phase !== 'incoming') {
    return (
      <>
        <audio ref={remoteAudioRef} autoPlay playsInline />
        <div className="cc-call-minimized" role="region" aria-label="Active call">
          <button
            type="button"
            className="cc-call-minimized-main"
            onClick={() => setMinimized(false)}
          >
            <span className="cc-call-minimized-dot" aria-hidden="true" />
            <span className="cc-call-minimized-text">
              <strong>{peerName}</strong>
              <span> · {statusLabel} · Tap to return</span>
            </span>
          </button>
          <button
            type="button"
            className="cc-call-minimized-end"
            aria-label="End call"
            onClick={() => controller.endCall()}
          >
            <PhoneOffIcon width={16} height={16} />
          </button>
        </div>
      </>
    );
  }

  return (
    <div
      className={`cc-call-screen ${isVideo ? 'cc-call-screen-video' : 'cc-call-screen-voice'}`}
      role="dialog"
      aria-modal="true"
      aria-label={`${isVideo ? 'Video' : 'Voice'} call with ${peerName}`}
      data-testid="call-screen"
      data-call-kind={call.kind}
      data-call-phase={call.phase}
    >
      {/* Dedicated unmuted remote audio element so voice always plays reliably */}
      <audio ref={remoteAudioRef} autoPlay playsInline />

      {/* Full-screen edge-to-edge remote video backdrop */}
      {isVideo && call.phase !== 'incoming' && (
        <video
          ref={remoteVideoRef}
          autoPlay
          playsInline
          className={`cc-call-remote-video ${call.remoteVideoActive ? 'is-live' : ''}`}
          data-testid="call-remote-video"
        />
      )}

      {/* Subtle ambient background when no remote video is playing */}
      {(!isVideo || !call.remoteVideoActive || call.phase === 'incoming') && (
        <div className="cc-call-backdrop" aria-hidden="true" />
      )}

      {/* Top header bar */}
      <header className="cc-call-topbar">
        <div className="cc-call-topbar-slot">
          {call.phase !== 'incoming' && (
            <button
              type="button"
              className="cc-call-top-btn"
              aria-label="Minimize call"
              onClick={() => setMinimized(true)}
            >
              <ChevronDownIcon width={22} height={22} />
            </button>
          )}
        </div>

        <div className="cc-call-topbar-center">
          <span className="cc-call-e2ee">
            <LockIcon width={12} height={12} />
            End-to-end encrypted
          </span>
          {isVideo && call.phase === 'connected' && call.remoteVideoActive && (
            <div className="cc-call-topbar-peer">
              <span className="cc-call-topbar-name">{peerName}</span>
              <span className="cc-call-topbar-timer">{statusLabel}</span>
            </div>
          )}
        </div>

        <div className="cc-call-topbar-slot cc-call-topbar-slot-end">
          {isVideo && call.phase !== 'incoming' && !call.cameraOff && call.canSwitchCamera && (
            <button
              type="button"
              className="cc-call-top-btn"
              aria-label="Switch camera"
              onClick={() => void controller.switchCallCamera()}
            >
              <SwitchCameraIcon width={20} height={20} />
            </button>
          )}
        </div>
      </header>

      {/* Centered peer identity + avatar (always shown for voice/incoming, and for video until remote stream is live) */}
      {(!isVideo || !call.remoteVideoActive || call.phase === 'incoming') && (
        <main className="cc-call-center">
          <h1 className="cc-call-peer-name">{peerName}</h1>
          <p className="cc-call-status" data-testid="call-status">
            {statusLabel}
          </p>
          <div className={`cc-call-avatar-wrap ${isRingingOrCalling ? 'is-pulsing' : ''}`}>
            {isRingingOrCalling && (
              <>
                <span className="cc-call-pulse-ring cc-call-pulse-ring-1" aria-hidden="true" />
                <span className="cc-call-pulse-ring cc-call-pulse-ring-2" aria-hidden="true" />
              </>
            )}
            <div className="cc-call-avatar-inner" aria-hidden="true">
              {peerName.slice(0, 1).toUpperCase()}
            </div>
          </div>
        </main>
      )}

      {/* Floating mirrored PiP self-view for video calls */}
      {isVideo && call.phase !== 'incoming' && call.localStream && !call.cameraOff && (
        <div className="cc-call-pip" data-testid="call-local-pip">
          <video
            ref={localVideoRef}
            autoPlay
            playsInline
            muted
            className="cc-call-local-video"
            style={{ transform: call.facingMode === 'user' ? 'scaleX(-1)' : 'none' }}
          />
        </div>
      )}

      {/* Bottom controls */}
      <footer className="cc-call-footer">
        {call.phase === 'incoming' ? (
          <div className="cc-call-incoming-actions">
            <div className="cc-call-action-col">
              <button
                type="button"
                className="cc-call-circle-btn cc-call-btn-decline"
                aria-label="Decline"
                onClick={() => controller.rejectCall()}
              >
                <PhoneOffIcon width={28} height={28} />
              </button>
              <span className="cc-call-action-label">Decline</span>
            </div>

            <div className="cc-call-action-col">
              <button
                type="button"
                className="cc-call-circle-btn cc-call-btn-accept"
                aria-label="Accept"
                onClick={() => void controller.acceptCall()}
              >
                {isVideo ? <VideoIcon width={28} height={28} /> : <PhoneIcon width={28} height={28} />}
              </button>
              <span className="cc-call-action-label">Accept</span>
            </div>
          </div>
        ) : (
          <div className="cc-call-dock" role="toolbar" aria-label="Call controls">
            {isVideo ? (
              <button
                type="button"
                className={`cc-call-dock-btn ${call.cameraOff ? 'is-active' : ''}`}
                aria-label={call.cameraOff ? 'Turn camera on' : 'Turn camera off'}
                aria-pressed={call.cameraOff}
                onClick={() => controller.toggleCallCamera()}
              >
                {call.cameraOff ? <VideoOffIcon width={22} height={22} /> : <VideoIcon width={22} height={22} />}
              </button>
            ) : (
              <button
                type="button"
                className={`cc-call-dock-btn ${speakerBoost ? 'is-active' : ''}`}
                aria-label={speakerBoost ? 'Speaker on' : 'Speaker off'}
                aria-pressed={speakerBoost}
                onClick={() => setSpeakerBoost((v) => !v)}
              >
                <SpeakerIcon width={22} height={22} />
              </button>
            )}

            <button
              type="button"
              className={`cc-call-dock-btn ${call.muted ? 'is-active' : ''}`}
              aria-label={call.muted ? 'Unmute microphone' : 'Mute microphone'}
              aria-pressed={call.muted}
              onClick={() => controller.toggleCallMute()}
            >
              {call.muted ? <MicOffIcon width={22} height={22} /> : <MicIcon width={22} height={22} />}
            </button>

            {isVideo && call.canSwitchCamera && (
              <button
                type="button"
                className="cc-call-dock-btn"
                aria-label="Switch camera"
                onClick={() => void controller.switchCallCamera()}
              >
                <SwitchCameraIcon width={22} height={22} />
              </button>
            )}

            <button
              type="button"
              className="cc-call-dock-btn cc-call-btn-end"
              aria-label="End call"
              onClick={() => controller.endCall()}
            >
              <PhoneOffIcon width={22} height={22} />
            </button>
          </div>
        )}
      </footer>
    </div>
  );
}
