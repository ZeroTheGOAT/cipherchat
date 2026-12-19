-- Persistent 1-to-1 voice & video call history records shown in chat timelines.

CREATE TABLE IF NOT EXISTS call_history (
  call_id          UUID PRIMARY KEY,
  chat_id          UUID NOT NULL REFERENCES chats (id) ON DELETE CASCADE,
  caller_id        UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  callee_id        UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind             TEXT NOT NULL CHECK (kind IN ('voice', 'video')),
  status           TEXT NOT NULL CHECK (status IN ('ringing', 'answered', 'missed', 'declined', 'cancelled', 'no_answer', 'failed')),
  started_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  connected_at     TIMESTAMPTZ,
  ended_at         TIMESTAMPTZ,
  duration_seconds INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS call_history_chat_idx ON call_history (chat_id, started_at);
CREATE INDEX IF NOT EXISTS call_history_caller_idx ON call_history (caller_id);
CREATE INDEX IF NOT EXISTS call_history_callee_idx ON call_history (callee_id);
