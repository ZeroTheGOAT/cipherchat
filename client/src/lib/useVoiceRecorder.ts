import { useEffect, useRef, useState } from 'react';
import { formatFileSize } from '@relayview/shared/payload';
import { MAX_MEDIA_BYTES } from '@relayview/shared/types';

const MIN_RECORDING_MS = 150;

type RecordingPhase = 'idle' | 'requesting' | 'recording' | 'finishing';
type RecordingSession = {
  recorder?: MediaRecorder;
  stream?: MediaStream;
  startedAt?: number;
  durationSeconds?: number;
};

export function useVoiceRecorder(onRecorded: (file: File, durationSeconds: number) => void, onError: (message: string) => void) {
  const [phase, setPhase] = useState<RecordingPhase>('idle');
  const active = useRef<RecordingSession | null>(null);

  function release() {
    const session = active.current;
    active.current = null;
    if (session?.recorder && session.recorder.state !== 'inactive') session.recorder.stop();
    session?.stream?.getTracks().forEach((track) => track.stop());
  }

  useEffect(() => release, []);

  function cancel() {
    release();
    setPhase('idle');
  }

  async function start() {
    if (active.current) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      onError('Voice recording is unavailable in this browser. You can attach an audio file.');
      return;
    }

    const session: RecordingSession = {};
    active.current = session;
    setPhase('requesting');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (active.current !== session) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }

      session.stream = stream;
      const recorder = new MediaRecorder(stream);
      session.recorder = recorder;
      const chunks: Blob[] = [];
      let size = 0;

      recorder.ondataavailable = ({ data }) => {
        if (active.current !== session || !data.size) return;
        size += data.size;
        if (size > MAX_MEDIA_BYTES) {
          cancel();
          onError(`Recording exceeds the ${formatFileSize(MAX_MEDIA_BYTES)} limit.`);
          return;
        }
        chunks.push(data);
      };
      recorder.onerror = () => {
        if (active.current !== session) return;
        cancel();
        onError('Could not record a voice message.');
      };
      recorder.onstop = () => {
        if (active.current !== session) return;
        cancel();
        if (session.durationSeconds === undefined) {
          onError('Microphone recording was interrupted.');
          return;
        }
        if (!size) {
          onError('No audio was recorded.');
          return;
        }
        // Some browsers use a video container label for an audio-only stream.
        const mimeType = (chunks[0]?.type || recorder.mimeType || 'audio/webm').replace(/^video\//, 'audio/');
        const extension = mimeType.split(';')[0]?.split('/')[1] || 'webm';
        onRecorded(new File(chunks, `Voice message.${extension}`, { type: mimeType }), session.durationSeconds);
      };
      recorder.start(1000);
      session.startedAt = performance.now();
      setPhase('recording');
    } catch (error) {
      if (active.current !== session) return;
      cancel();
      onError(error instanceof DOMException && error.name === 'NotAllowedError'
        ? 'Allow microphone access to record a voice message.'
        : 'Could not start the microphone. You can attach an audio file.');
    }
  }

  function stop() {
    const session = active.current;
    if (!session) return;
    const { recorder, startedAt } = session;
    if (!recorder || startedAt === undefined) {
      cancel();
      return;
    }
    if (recorder.state !== 'recording') return;
    const elapsed = performance.now() - startedAt;
    if (elapsed < MIN_RECORDING_MS) {
      cancel();
      onError('Hold the microphone button to record, then release to send.');
      return;
    }
    session.durationSeconds = elapsed / 1000;
    setPhase('finishing');
    recorder.stop();
    session.stream?.getTracks().forEach((track) => track.stop());
  }

  return { phase, start, stop, cancel };
}
