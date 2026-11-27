/**
 * 1-to-1 WebRTC Voice & Video call manager (DTLS-SRTP encrypted peer-to-peer).
 * Signaling (SDP offer/answer + ICE candidates) travels over the authenticated
 * Socket.IO channel; media streams flow directly between browsers.
 */

import type { CallAnswerPayload, CallControlPayload, CallIcePayload, CallOfferPayload } from '@relayview/shared/types';
import { newUuid } from '@relayview/shared/util';

export type CallPhase = 'idle' | 'outgoing' | 'incoming' | 'connecting' | 'connected';

export interface CallState {
  phase: CallPhase;
  callId: string | null;
  chatId: string | null;
  peerId: string | null;
  peerUsername: string | null;
  kind: 'voice' | 'video';
  muted: boolean;
  cameraOff: boolean;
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
  startedAt: null,
  error: null,
  localStream: null,
  remoteStream: null,
};

interface SignalSink {
  emitOffer: (p: { callId: string; chatId: string; toUserId: string; kind: 'voice' | 'video'; sdp: RTCSessionDescriptionInit }) => void;
  emitAnswer: (p: { callId: string; chatId: string; toUserId: string; sdp: RTCSessionDescriptionInit }) => void;
  emitIce: (p: { callId: string; chatId: string; toUserId: string; candidate: RTCIceCandidateInit }) => void;
  emitReject: (p: { callId: string; chatId: string; toUserId: string; reason?: string }) => void;
  emitHangup: (p: { callId: string; chatId: string; toUserId: string; reason?: string }) => void;
}

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
};

export class WebRtcCallManager {
  state: CallState = { ...idleCallState };
  private pc: RTCPeerConnection | null = null;
  private pendingOffer: CallOfferPayload | null = null;
  private pendingIce: RTCIceCandidateInit[] = [];
  private onChange: (next: CallState) => void;
  private sink: SignalSink;

  constructor(sink: SignalSink, onChange: (next: CallState) => void) {
    this.sink = sink;
    this.onChange = onChange;
  }

  private set(partial: Partial<CallState>): void {
    this.state = { ...this.state, ...partial };
    this.onChange(this.state);
  }

  private createPeerConnection(callId: string, chatId: string, peerId: string): RTCPeerConnection {
    const pc = new RTCPeerConnection(RTC_CONFIG);
    const remoteStream = new MediaStream();
    this.set({ remoteStream });

    pc.ontrack = (evt) => {
      for (const track of evt.streams[0]?.getTracks() ?? [evt.track]) {
        if (!remoteStream.getTracks().some((t) => t.id === track.id)) {
          remoteStream.addTrack(track);
        }
      }
      this.set({ remoteStream });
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

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') {
        this.set({ phase: 'connected', startedAt: this.state.startedAt ?? Date.now() });
      } else if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        this.cleanup();
      }
    };

    this.pc = pc;
    return pc;
  }

  private async acquireMedia(kind: 'voice' | 'video'): Promise<MediaStream | null> {
    if (!navigator.mediaDevices?.getUserMedia) {
      this.set({ error: 'Calls require a secure browser context with microphone/camera access.' });
      return null;
    }
    try {
      return await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: kind === 'video',
      });
    } catch {
      this.set({ error: 'Could not access microphone or camera. Check browser permissions.' });
      return null;
    }
  }

  async startCall(chatId: string, peerId: string, peerUsername: string, kind: 'voice' | 'video'): Promise<void> {
    if (this.state.phase !== 'idle') return;
    const stream = await this.acquireMedia(kind);
    if (!stream) return;

    const callId = newUuid();
    this.pendingIce = [];
    this.set({
      phase: 'outgoing',
      callId,
      chatId,
      peerId,
      peerUsername,
      kind,
      muted: false,
      cameraOff: kind === 'voice',
      startedAt: null,
      error: null,
      localStream: stream,
    });

    const pc = this.createPeerConnection(callId, chatId, peerId);
    for (const track of stream.getTracks()) pc.addTrack(track, stream);

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    this.sink.emitOffer({ callId, chatId, toUserId: peerId, kind, sdp: offer });
  }

  handleOffer(payload: CallOfferPayload): void {
    if (this.state.phase !== 'idle') {
      this.sink.emitReject({
        callId: payload.callId,
        chatId: payload.chatId,
        toUserId: payload.fromUserId,
        reason: 'busy',
      });
      return;
    }
    this.pendingOffer = payload;
    this.pendingIce = [];
    this.set({
      phase: 'incoming',
      callId: payload.callId,
      chatId: payload.chatId,
      peerId: payload.fromUserId,
      peerUsername: payload.fromUsername,
      kind: payload.kind,
      muted: false,
      cameraOff: payload.kind === 'voice',
      startedAt: null,
      error: null,
      localStream: null,
      remoteStream: null,
    });
  }

  async acceptCall(): Promise<void> {
    const offer = this.pendingOffer;
    if (!offer || this.state.phase !== 'incoming') return;
    const stream = await this.acquireMedia(offer.kind);
    if (!stream) {
      this.rejectCall();
      return;
    }

    this.set({ phase: 'connecting', localStream: stream, error: null });
    const pc = this.createPeerConnection(offer.callId, offer.chatId, offer.fromUserId);
    for (const track of stream.getTracks()) pc.addTrack(track, stream);

    await pc.setRemoteDescription(new RTCSessionDescription(offer.sdp));
    await this.flushPendingIce();

    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    this.sink.emitAnswer({
      callId: offer.callId,
      chatId: offer.chatId,
      toUserId: offer.fromUserId,
      sdp: answer,
    });
    this.pendingOffer = null;
  }

  async handleAnswer(payload: CallAnswerPayload): Promise<void> {
    if (!this.pc || this.state.callId !== payload.callId) return;
    this.set({ phase: 'connecting' });
    await this.pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
    await this.flushPendingIce();
  }

  async handleIce(payload: CallIcePayload): Promise<void> {
    if (this.state.callId !== payload.callId) return;
    if (this.pc && this.pc.remoteDescription) {
      await this.pc.addIceCandidate(new RTCIceCandidate(payload.candidate)).catch(() => {});
    } else {
      this.pendingIce.push(payload.candidate);
    }
  }

  private async flushPendingIce(): Promise<void> {
    if (!this.pc) return;
    const queued = this.pendingIce;
    this.pendingIce = [];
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
    this.cleanup(payload.reason === 'busy' ? 'User is busy on another call.' : 'Call declined.');
  }

  handleRemoteHangup(payload: CallControlPayload): void {
    if (this.state.callId !== payload.callId) return;
    this.cleanup();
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
    const nextOff = !this.state.cameraOff;
    for (const t of stream.getVideoTracks()) t.enabled = !nextOff;
    this.set({ cameraOff: nextOff });
  }

  clearError(): void {
    if (this.state.error) this.set({ error: null });
  }

  cleanup(error: string | null = null): void {
    this.pendingOffer = null;
    this.pendingIce = [];
    if (this.state.localStream) {
      for (const t of this.state.localStream.getTracks()) t.stop();
    }
    if (this.pc) {
      this.pc.ontrack = null;
      this.pc.onicecandidate = null;
      this.pc.onconnectionstatechange = null;
      this.pc.close();
      this.pc = null;
    }
    this.state = { ...idleCallState, error };
    this.onChange(this.state);
  }
}
