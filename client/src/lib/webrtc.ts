/**
 * 1-to-1 WebRTC Voice & Video call manager (DTLS-SRTP encrypted peer-to-peer).
 * Signaling (SDP offer/answer + ICE candidates) travels over the authenticated
 * Socket.IO channel; media streams flow directly between browsers.
 */

import type {
  CallAnswerPayload,
  CallControlPayload,
  CallIcePayload,
  CallKind,
  CallOfferPayload,
  RtcIceServer,
} from '@relayview/shared/types';
import { newUuid } from '@relayview/shared/util';

export type CallPhase = 'idle' | 'outgoing' | 'ringing' | 'incoming' | 'connecting' | 'connected';

export interface CallState {
  phase: CallPhase;
  callId: string | null;
  chatId: string | null;
  peerId: string | null;
  peerUsername: string | null;
  kind: CallKind;
  muted: boolean;
  cameraOff: boolean;
  facingMode: 'user' | 'environment';
  canSwitchCamera: boolean;
  remoteVideoActive: boolean;
  remoteStreamVersion: number;
  startedAt: number | null;
  error: string | null;
  localStream: MediaStream | null;
  remoteStream: MediaStream | null;
}

export const idleCallState: CallState = {
  phase: 'idle',
  callId: null,
  chatId: null,
  peerId: null,
  peerUsername: null,
  kind: 'voice',
  muted: false,
  cameraOff: false,
  facingMode: 'user',
  canSwitchCamera: false,
  remoteVideoActive: false,
  remoteStreamVersion: 0,
  startedAt: null,
  error: null,
  localStream: null,
  remoteStream: null,
};

interface SignalSink {
  emitOffer: (p: {
    callId: string;
    chatId: string;
    toUserId: string;
    kind: CallKind;
    sdp: RTCSessionDescriptionInit;
    iceRestart?: boolean;
  }) => void;
  emitRinging: (p: { callId: string; chatId: string; toUserId: string }) => void;
  emitAnswer: (p: { callId: string; chatId: string; toUserId: string; sdp: RTCSessionDescriptionInit }) => void;
  emitIce: (p: { callId: string; chatId: string; toUserId: string; candidate: RTCIceCandidateInit }) => void;
  emitReject: (p: { callId: string; chatId: string; toUserId: string; reason?: string }) => void;
  emitHangup: (p: { callId: string; chatId: string; toUserId: string; reason?: string }) => void;
}

const FALLBACK_ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
  { urls: 'stun:global.stun.twilio.com:3478' },
];

const RING_TIMEOUT_MS = 45_000;
const DISCONNECT_GRACE_MS = 4_000;

export class WebRtcCallManager {
  state: CallState = { ...idleCallState };
  private pc: RTCPeerConnection | null = null;
  private iceServers: RTCIceServer[] = [...FALLBACK_ICE_SERVERS];
  private pendingOffer: CallOfferPayload | null = null;
  /** Keyed by callId so early ICE candidates arriving before call:offer are never dropped */
  private pendingIceByCall = new Map<string, RTCIceCandidateInit[]>();
  private ringTimer: ReturnType<typeof setTimeout> | null = null;
  private disconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private isCaller = false;
  private iceRestartAttempted = false;
  private onChange: (next: CallState) => void;
  private sink: SignalSink;

  constructor(sink: SignalSink, onChange: (next: CallState) => void) {
    this.sink = sink;
    this.onChange = onChange;
  }

  setIceServers(servers: RtcIceServer[]): void {
    if (Array.isArray(servers) && servers.length > 0) {
      this.iceServers = servers.map((s) => ({
        urls: s.urls,
        ...(s.username ? { username: s.username } : {}),
        ...(s.credential ? { credential: s.credential } : {}),
      }));
    }
  }

  private set(partial: Partial<CallState>): void {
    this.state = { ...this.state, ...partial };
    this.onChange(this.state);
  }

  private clearTimers(): void {
    if (this.ringTimer) {
      clearTimeout(this.ringTimer);
      this.ringTimer = null;
    }
    if (this.disconnectTimer) {
      clearTimeout(this.disconnectTimer);
      this.disconnectTimer = null;
    }
  }

  private async detectSwitchableCameras(): Promise<boolean> {
    try {
      if (!navigator.mediaDevices?.enumerateDevices) return false;
      const devices = await navigator.mediaDevices.enumerateDevices();
      return devices.filter((d) => d.kind === 'videoinput').length > 1;
    } catch {
      return false;
    }
  }

  private refreshRemoteStream(tracksSource: MediaStream): void {
    const tracks = tracksSource.getTracks().filter((t) => t.readyState !== 'ended');
    const nextStream = new MediaStream(tracks);
    const hasActiveVideo = tracks.some((t) => t.kind === 'video' && t.enabled && !t.muted);
    this.set({
      remoteStream: nextStream,
      remoteStreamVersion: this.state.remoteStreamVersion + 1,
      remoteVideoActive: hasActiveVideo,
    });
  }

  private markConnected(): void {
    this.clearTimers();
    this.iceRestartAttempted = false;
    if (this.state.phase !== 'connected') {
      this.set({ phase: 'connected', startedAt: this.state.startedAt ?? Date.now(), error: null });
    }
  }

  private async attemptIceRestart(): Promise<void> {
    const pc = this.pc;
    const { callId, chatId, peerId, kind } = this.state;
    if (!pc || !callId || !chatId || !peerId) return;
    if (this.iceRestartAttempted) {
      this.sink.emitHangup({ callId, chatId, toUserId: peerId, reason: 'failed' });
      this.cleanup('Could not connect call. Your network or firewall may be blocking peer-to-peer media.');
      return;
    }
    this.iceRestartAttempted = true;
    try {
      if (this.isCaller) {
        if (typeof pc.restartIce === 'function') pc.restartIce();
        const offer = await pc.createOffer({ iceRestart: true });
        await pc.setLocalDescription(offer);
        this.sink.emitOffer({ callId, chatId, toUserId: peerId, kind, sdp: offer, iceRestart: true });
      } else if (typeof pc.restartIce === 'function') {
        pc.restartIce();
      }
    } catch {
      this.sink.emitHangup({ callId, chatId, toUserId: peerId, reason: 'failed' });
      this.cleanup('Could not reconnect call. Please try again.');
    }
  }

  private createPeerConnection(callId: string, chatId: string, peerId: string): RTCPeerConnection {
    const pc = new RTCPeerConnection({
      iceServers: this.iceServers,
      iceCandidatePoolSize: 10,
    });
    const trackCollector = new MediaStream();
    this.set({ remoteStream: new MediaStream(), remoteStreamVersion: 1, remoteVideoActive: false });

    pc.ontrack = (evt) => {
      const incomingTracks = evt.streams[0]?.getTracks() ?? [evt.track];
      for (const track of incomingTracks) {
        if (!trackCollector.getTracks().some((t) => t.id === track.id)) {
          trackCollector.addTrack(track);
          track.onunmute = () => this.refreshRemoteStream(trackCollector);
          track.onmute = () => this.refreshRemoteStream(trackCollector);
          track.onended = () => this.refreshRemoteStream(trackCollector);
        }
      }
      this.refreshRemoteStream(trackCollector);
    };

    pc.onicecandidate = (evt) => {
      if (evt.candidate) {
        this.sink.emitIce({
          callId,
          chatId,
          toUserId: peerId,
          candidate: evt.candidate.toJSON(),
        });
      }
    };

    const handleStateTransition = () => {
      if (this.pc !== pc) return;
      const conn = pc.connectionState;
      const ice = pc.iceConnectionState;

      if (conn === 'connected' || ice === 'connected' || ice === 'completed') {
        this.markConnected();
        return;
      }

      if (conn === 'failed' || ice === 'failed') {
        void this.attemptIceRestart();
        return;
      }

      if (conn === 'disconnected' || ice === 'disconnected') {
        if (!this.disconnectTimer && this.state.phase === 'connected') {
          this.disconnectTimer = setTimeout(() => {
            this.disconnectTimer = null;
            if (
              this.pc === pc &&
              (pc.connectionState === 'disconnected' || pc.iceConnectionState === 'disconnected')
            ) {
              void this.attemptIceRestart();
            }
          }, DISCONNECT_GRACE_MS);
        }
        return;
      }

      if (conn === 'closed') {
        this.cleanup();
      }
    };

    pc.onconnectionstatechange = handleStateTransition;
    pc.oniceconnectionstatechange = handleStateTransition;

    this.pc = pc;
    return pc;
  }

  private async acquireMedia(
    kind: CallKind,
    facingMode: 'user' | 'environment' = 'user',
  ): Promise<{ stream: MediaStream; cameraFallback: boolean } | null> {
    if (!navigator.mediaDevices?.getUserMedia) {
      this.set({ error: 'Calls require HTTPS and microphone/camera access.' });
      return null;
    }

    if (kind === 'video') {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
          video: { facingMode, width: { ideal: 1280 }, height: { ideal: 720 } },
        });
        return { stream, cameraFallback: false };
      } catch {
        // Retry with unconstrained video (e.g. desktop webcams / virtual devices)
        try {
          const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
          return { stream, cameraFallback: false };
        } catch {
          // Graceful fallback to audio-only if camera is unavailable
          try {
            const audioOnly = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
            return { stream: audioOnly, cameraFallback: true };
          } catch {
            this.set({ error: 'Could not access microphone or camera. Check browser permissions.' });
            return null;
          }
        }
      }
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: false,
      });
      return { stream, cameraFallback: false };
    } catch {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
        return { stream, cameraFallback: false };
      } catch {
        this.set({ error: 'Could not access microphone. Check browser permissions.' });
        return null;
      }
    }
  }

  async startCall(chatId: string, peerId: string, peerUsername: string, kind: CallKind): Promise<void> {
    if (this.state.phase !== 'idle') return;
    const acquired = await this.acquireMedia(kind, 'user');
    if (!acquired) return;

    const { stream, cameraFallback } = acquired;
    const canSwitchCamera = kind === 'video' && !cameraFallback ? await this.detectSwitchableCameras() : false;
    const callId = newUuid();
    this.isCaller = true;
    this.iceRestartAttempted = false;
    this.pendingIceByCall.delete(callId);

    this.set({
      phase: 'outgoing',
      callId,
      chatId,
      peerId,
      peerUsername,
      kind,
      muted: false,
      cameraOff: kind === 'voice' || cameraFallback,
      facingMode: 'user',
      canSwitchCamera,
      remoteVideoActive: false,
      startedAt: null,
      error: cameraFallback ? 'Camera unavailable — joined with audio only.' : null,
      localStream: stream,
    });

    try {
      const pc = this.createPeerConnection(callId, chatId, peerId);
      for (const track of stream.getTracks()) pc.addTrack(track, stream);

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      this.sink.emitOffer({ callId, chatId, toUserId: peerId, kind, sdp: offer });

      this.ringTimer = setTimeout(() => {
        if (this.state.callId === callId && (this.state.phase === 'outgoing' || this.state.phase === 'ringing')) {
          this.sink.emitHangup({ callId, chatId, toUserId: peerId, reason: 'no_answer' });
          this.cleanup('No answer.');
        }
      }, RING_TIMEOUT_MS);
    } catch {
      this.cleanup('Could not start call. Please try again.');
    }
  }

  handleOffer(payload: CallOfferPayload): void {
    // Seamless ICE-restart re-offer on an active call
    if (payload.iceRestart && this.pc && this.state.callId === payload.callId) {
      void (async () => {
        try {
          await this.pc!.setRemoteDescription(new RTCSessionDescription(payload.sdp));
          await this.flushPendingIce(payload.callId);
          const answer = await this.pc!.createAnswer();
          await this.pc!.setLocalDescription(answer);
          this.sink.emitAnswer({
            callId: payload.callId,
            chatId: payload.chatId,
            toUserId: payload.fromUserId,
            sdp: answer,
          });
        } catch {
          // ignore transient restart errors
        }
      })();
      return;
    }

    if (this.state.phase !== 'idle') {
      this.sink.emitReject({
        callId: payload.callId,
        chatId: payload.chatId,
        toUserId: payload.fromUserId,
        reason: 'busy',
      });
      return;
    }

    this.isCaller = false;
    this.iceRestartAttempted = false;
    this.pendingOffer = payload;
    // IMPORTANT: do NOT clear pendingIceByCall for payload.callId — early ICE candidates may already be queued!

    this.set({
      phase: 'incoming',
      callId: payload.callId,
      chatId: payload.chatId,
      peerId: payload.fromUserId,
      peerUsername: payload.fromUsername,
      kind: payload.kind,
      muted: false,
      cameraOff: payload.kind === 'voice',
      facingMode: 'user',
      canSwitchCamera: false,
      remoteVideoActive: false,
      startedAt: null,
      error: null,
      localStream: null,
      remoteStream: null,
    });

    // Notify caller that our device is ringing
    this.sink.emitRinging({
      callId: payload.callId,
      chatId: payload.chatId,
      toUserId: payload.fromUserId,
    });
  }

  handleRinging(payload: CallControlPayload): void {
    if (this.state.callId !== payload.callId) return;
    if (this.state.phase === 'outgoing') {
      this.set({ phase: 'ringing' });
    }
  }

  async acceptCall(): Promise<void> {
    const offer = this.pendingOffer;
    if (!offer || this.state.phase !== 'incoming') return;
    const acquired = await this.acquireMedia(offer.kind, 'user');
    if (!acquired) {
      this.rejectCall();
      return;
    }

    const { stream, cameraFallback } = acquired;
    const canSwitchCamera = offer.kind === 'video' && !cameraFallback ? await this.detectSwitchableCameras() : false;

    this.set({
      phase: 'connecting',
      localStream: stream,
      cameraOff: offer.kind === 'voice' || cameraFallback,
      canSwitchCamera,
      error: cameraFallback ? 'Camera unavailable — joined with audio only.' : null,
    });

    try {
      const pc = this.createPeerConnection(offer.callId, offer.chatId, offer.fromUserId);
      for (const track of stream.getTracks()) pc.addTrack(track, stream);

      await pc.setRemoteDescription(new RTCSessionDescription(offer.sdp));
      await this.flushPendingIce(offer.callId);

      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      this.sink.emitAnswer({
        callId: offer.callId,
        chatId: offer.chatId,
        toUserId: offer.fromUserId,
        sdp: answer,
      });
      this.pendingOffer = null;
    } catch {
      this.sink.emitHangup({
        callId: offer.callId,
        chatId: offer.chatId,
        toUserId: offer.fromUserId,
        reason: 'failed',
      });
      this.cleanup('Could not connect call. Please try again.');
    }
  }

  async handleAnswer(payload: CallAnswerPayload): Promise<void> {
    if (!this.pc || this.state.callId !== payload.callId) return;
    if (this.ringTimer) {
      clearTimeout(this.ringTimer);
      this.ringTimer = null;
    }
    if (this.state.phase !== 'connected') {
      this.set({ phase: 'connecting' });
    }
    try {
      await this.pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
      await this.flushPendingIce(payload.callId);
    } catch {
      // ignore duplicate/stale answer
    }
  }

  async handleIce(payload: CallIcePayload): Promise<void> {
    if (this.pc && this.state.callId === payload.callId && this.pc.remoteDescription) {
      await this.pc.addIceCandidate(new RTCIceCandidate(payload.candidate)).catch(() => {});
      return;
    }
    // Queue by callId even if call:offer has not arrived yet!
    const list = this.pendingIceByCall.get(payload.callId) ?? [];
    list.push(payload.candidate);
    if (list.length <= 128) {
      this.pendingIceByCall.set(payload.callId, list);
    }
  }

  private async flushPendingIce(callId: string): Promise<void> {
    if (!this.pc) return;
    const queued = this.pendingIceByCall.get(callId);
    if (!queued || queued.length === 0) return;
    this.pendingIceByCall.delete(callId);
    for (const c of queued) {
      await this.pc.addIceCandidate(new RTCIceCandidate(c)).catch(() => {});
    }
  }

  rejectCall(): void {
    const { callId, chatId, peerId } = this.state;
    if (callId && chatId && peerId) {
      this.sink.emitReject({ callId, chatId, toUserId: peerId, reason: 'declined' });
    }
    this.cleanup();
  }

  endCall(): void {
    const { callId, chatId, peerId } = this.state;
    if (callId && chatId && peerId) {
      this.sink.emitHangup({ callId, chatId, toUserId: peerId });
    }
    this.cleanup();
  }

  handleRemoteReject(payload: CallControlPayload): void {
    if (this.state.callId !== payload.callId) return;
    const msg =
      payload.reason === 'busy'
        ? 'User is busy on another call.'
        : payload.reason === 'offline'
          ? 'Contact is currently offline.'
          : 'Call declined.';
    this.cleanup(msg);
  }

  handleRemoteHangup(payload: CallControlPayload): void {
    if (this.state.callId !== payload.callId) return;
    const msg = payload.reason === 'failed' ? 'Call disconnected due to a network error.' : null;
    this.cleanup(msg);
  }

  toggleMute(): void {
    const stream = this.state.localStream;
    if (!stream) return;
    const nextMuted = !this.state.muted;
    for (const t of stream.getAudioTracks()) t.enabled = !nextMuted;
    this.set({ muted: nextMuted });
  }

  toggleCamera(): void {
    const stream = this.state.localStream;
    if (!stream) return;
    const videoTracks = stream.getVideoTracks();
    if (videoTracks.length === 0) return;
    const nextOff = !this.state.cameraOff;
    for (const t of videoTracks) t.enabled = !nextOff;
    this.set({ cameraOff: nextOff });
  }

  async switchCamera(): Promise<void> {
    if (this.state.kind !== 'video' || !this.state.localStream || !this.pc) return;
    const nextFacing = this.state.facingMode === 'user' ? 'environment' : 'user';
    try {
      const nextVideoStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: nextFacing, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      const newTrack = nextVideoStream.getVideoTracks()[0];
      if (!newTrack) return;

      const sender = this.pc.getSenders().find((s) => s.track?.kind === 'video');
      if (sender) await sender.replaceTrack(newTrack);

      const oldStream = this.state.localStream;
      for (const oldTrack of oldStream.getVideoTracks()) {
        oldTrack.stop();
      }
      const nextLocal = new MediaStream([...oldStream.getAudioTracks(), newTrack]);
      newTrack.enabled = !this.state.cameraOff;
      this.set({ localStream: nextLocal, facingMode: nextFacing });
    } catch {
      this.set({ error: 'Could not switch camera.' });
    }
  }

  clearError(): void {
    if (this.state.error) this.set({ error: null });
  }

  cleanup(error: string | null = null): void {
    this.clearTimers();
    if (this.state.callId) {
      this.pendingIceByCall.delete(this.state.callId);
    }
    this.pendingOffer = null;
    this.isCaller = false;
    this.iceRestartAttempted = false;
    if (this.state.localStream) {
      for (const t of this.state.localStream.getTracks()) t.stop();
    }
    if (this.pc) {
      this.pc.ontrack = null;
      this.pc.onicecandidate = null;
      this.pc.onconnectionstatechange = null;
      this.pc.oniceconnectionstatechange = null;
      this.pc.close();
      this.pc = null;
    }
    this.state = { ...idleCallState, error };
    this.onChange(this.state);
  }
}
