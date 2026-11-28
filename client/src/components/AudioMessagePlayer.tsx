import { useRef, useState } from 'react';
import { Avatar } from '@astryxdesign/core/Avatar';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Slider } from '@astryxdesign/core/Slider';
import { Text } from '@astryxdesign/core/Text';
import { WAVEFORM_BARS } from '../lib/media-cache.ts';
import { MicIcon, PauseIcon, PlayIcon } from './Icons.tsx';

const silentWaveform = Array<number>(WAVEFORM_BARS).fill(0);

function formatTime(seconds: number): string {
  const whole = Math.floor(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

export function AudioMessagePlayer({ url, durationSeconds, voice, onEnded, onError }: {
  url: string;
  durationSeconds?: number;
  voice?: { senderName: string; listened: boolean; waveform?: number[]; onPlayback?: () => void };
  onEnded?: () => void;
  onError?: () => void;
}) {
  const audio = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [mediaDuration, setMediaDuration] = useState(0);
  const [position, setPosition] = useState(0);
  const [failed, setFailed] = useState(false);
  const [seekerFocused, setSeekerFocused] = useState(false);
  const duration = mediaDuration || durationSeconds || 0;
  const progress = duration ? Math.min(position / duration, 1) : 0;
  const waveform = voice?.waveform ?? silentWaveform;
  const initial = voice?.senderName.match(/\p{L}|\p{N}/u)?.[0];

  function syncTime(element: HTMLAudioElement) {
    const knownDuration = Number.isFinite(element.duration)
      ? element.duration
      : element.seekable.length ? element.seekable.end(element.seekable.length - 1) : 0;
    if (Number.isFinite(knownDuration) && knownDuration > 0) setMediaDuration(knownDuration);
    setPosition(element.currentTime);
  }

  function reportPlayback(element: HTMLAudioElement) {
    if (!voice?.listened && element.played.length > 0) voice?.onPlayback?.();
  }

  function seek(seconds: number) {
    if (!audio.current) return;
    const nextTime = Math.min(seconds, duration);
    audio.current.currentTime = nextTime;
    setPosition(nextTime);
  }

  function playbackError() {
    setFailed(true);
    onError?.();
  }

  async function togglePlayback() {
    const element = audio.current;
    if (!element) return;
    if (!element.paused) {
      element.pause();
      return;
    }
    try {
      await element.play();
      setFailed(false);
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) setFailed(true);
    }
  }

  return (
    <VStack
      gap={0}
      width="100%"
      maxWidth="17.5rem"
      role={voice && 'group'}
      aria-label={voice && (voice.listened ? 'Voice message · Listened' : 'Voice message · Not listened')}
      style={{
        minWidth: 0,
        color: voice && (voice.listened ? 'var(--color-text-secondary)' : 'var(--color-text-primary)'),
      }}
    >
      <audio
        ref={audio}
        src={url}
        preload="metadata"
        onLoadedMetadata={(event) => syncTime(event.currentTarget)}
        onDurationChange={(event) => syncTime(event.currentTarget)}
        onTimeUpdate={(event) => {
          syncTime(event.currentTarget);
          reportPlayback(event.currentTarget);
        }}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={(event) => {
          reportPlayback(event.currentTarget);
          setPlaying(false);
          setPosition(0);
          onEnded?.();
        }}
        onError={playbackError}
      />
      <HStack gap={2} align="center">
        {voice && (
          <Avatar
            name={initial}
            alt={voice.senderName}
            size={32}
            tooltip={false}
            status={<Icon icon={MicIcon} size="xsm" />}
            style={{ flexShrink: 0, opacity: voice.listened ? 0.75 : 1 }}
          />
        )}
        <IconButton
          label={playing ? 'Pause audio' : 'Play audio'}
          variant="ghost"
          icon={<Icon icon={playing ? PauseIcon : PlayIcon} />}
          onClick={() => void togglePlayback()}
          style={{ flexShrink: 0, borderRadius: 'var(--radius-full)', color: voice && 'inherit' }}
        />
        <VStack gap={0} data-audio-progress style={{ flex: 1, minWidth: 0 }}>
          <VStack
            gap={0}
            onFocusCapture={voice ? () => setSeekerFocused(true) : undefined}
            onBlurCapture={voice ? () => setSeekerFocused(false) : undefined}
            style={{ position: 'relative', borderRadius: 'var(--radius-inner)', outline: seekerFocused ? 'var(--border-width) solid currentColor' : undefined }}
          >
            {voice && (
              <HStack
                as="span"
                aria-hidden="true"
                data-audio-waveform={voice.waveform ? 'decoded' : 'flat'}
                align="center"
                hAlign="between"
                gap={0}
                style={{
                  position: 'absolute',
                  inset: 0,
                  pointerEvents: 'none',
                }}
              >
                {waveform.map((level, index) => (
                  <HStack
                    as="span"
                    key={index}
                    style={{
                      height: `calc(var(--spacing-6) * ${Math.max(0.12, level)})`,
                      width: 'var(--spacing-0-5)',
                      borderRadius: 'var(--radius-full)',
                      background: 'currentColor',
                      opacity: progress > 0 && (index + 0.5) / waveform.length > progress ? 0.6 : 1,
                    }}
                  />
                ))}
                {!!duration && (
                  <HStack
                    as="span"
                    style={{
                      position: 'absolute',
                      insetInlineStart: `clamp(0%, calc(${progress * 100}% - var(--spacing-1)), calc(100% - var(--spacing-2)))`,
                      width: 'var(--spacing-2)',
                      height: 'var(--spacing-2)',
                      borderRadius: 'var(--radius-full)',
                      background: 'currentColor',
                    }}
                  />
                )}
              </HStack>
            )}
            <Slider
              label="Audio playback position"
              isLabelHidden
              isDisabled={!duration}
              valueDisplay="none"
              min={0}
              max={duration || 1}
              step={0.1}
              value={Math.min(position, duration)}
              formatValue={formatTime}
              onChange={seek}
              containerStyle={voice ? { opacity: 0 } : undefined}
              controlStyle={voice ? { minHeight: 'var(--spacing-6)' } : undefined}
            />
          </VStack>
          {voice && <Text size="sm" type="inherit" color="inherit">{formatTime(position || duration)}</Text>}
        </VStack>
        {!voice && <Text size="sm" type="supporting" style={{ flexShrink: 0, fontVariantNumeric: 'tabular-nums' }}>
          {formatTime(position || duration)}
        </Text>}
      </HStack>
      {failed && <Text size="sm" type="supporting" role="status">Could not play this audio.</Text>}
    </VStack>
  );
}
