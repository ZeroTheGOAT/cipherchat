import type { CallHistoryRecord } from '@relayview/shared/types';
import { PhoneIcon, VideoIcon } from './Icons.tsx';

function formatCallDuration(seconds: number): string {
  if (seconds < 60) return `${seconds} sec`;
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;
  if (hrs > 0) {
    return mins > 0 ? `${hrs} hr ${mins} min` : `${hrs} hr`;
  }
  return secs > 0 ? `${mins} min ${secs} sec` : `${mins} min`;
}

function formatCallTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

interface CallHistoryCardProps {
  record: CallHistoryRecord;
  isOutgoing: boolean;
  onCallBack: (kind: 'voice' | 'video') => void;
  disabled?: boolean;
}

/**
 * WhatsApp-style in-chat call history card.
 * Clicking or tapping the card initiates a call back to the contact.
 */
export function CallHistoryCard({ record, isOutgoing, onCallBack, disabled }: CallHistoryCardProps) {
  const isVideo = record.kind === 'video';
  const isAnswered = record.status === 'answered';

  // Missed/declined/no-answer/failed calls use a red badge tint just like WhatsApp
  const isMissedStyle =
    !isAnswered &&
    (record.status === 'missed' ||
      record.status === 'declined' ||
      record.status === 'failed' ||
      record.status === 'no_answer' ||
      (!isOutgoing && record.status === 'cancelled'));

  let title: string;
  if (isAnswered) {
    title = isVideo ? 'Video call' : 'Voice call';
  } else if (record.status === 'declined') {
    title = 'Declined';
  } else if (record.status === 'failed') {
    title = 'Call failed';
  } else if (!isOutgoing) {
    // Incoming unanswered / cancelled / missed call
    title = isVideo ? 'Missed video call' : 'Missed voice call';
  } else if (record.status === 'no_answer') {
    title = 'No answer';
  } else if (record.status === 'cancelled') {
    title = 'Cancelled';
  } else {
    title = isVideo ? 'Missed video call' : 'Missed voice call';
  }

  const subtitle = isAnswered
    ? formatCallDuration(Math.max(1, record.durationSeconds))
    : 'Tap to call back';

  const timestamp = formatCallTime(record.startedAt);

  return (
    <div className={`cc-call-card-row ${isOutgoing ? 'is-outgoing' : 'is-incoming'}`}>
      <button
        type="button"
        className={`cc-call-card ${isOutgoing ? 'is-outgoing' : 'is-incoming'}`}
        data-testid="call-history-card"
        data-call-id={record.callId}
        data-call-status={record.status}
        disabled={disabled}
        onClick={() => onCallBack(record.kind)}
        aria-label={`${title}, ${subtitle}. Call back`}
      >
        <span
          className={`cc-call-card-badge ${isMissedStyle ? 'is-missed' : 'is-answered'}`}
          aria-hidden="true"
        >
          {isVideo ? <VideoIcon width={18} height={18} /> : <PhoneIcon width={18} height={18} />}
        </span>

        <span className="cc-call-card-body">
          <span className={`cc-call-card-title ${isMissedStyle ? 'is-missed' : ''}`}>{title}</span>
          <span className="cc-call-card-sub">{subtitle}</span>
        </span>

        <span className="cc-call-card-time">{timestamp}</span>
      </button>
    </div>
  );
}
