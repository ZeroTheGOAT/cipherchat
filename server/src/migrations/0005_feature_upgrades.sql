-- Feature upgrades: privacy settings, device sessions, recovery keys, WebAuthn biometrics, blocked users, time-locked messages.

ALTER TABLE users ADD COLUMN IF NOT EXISTS read_receipts_enabled BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE users ADD COLUMN IF NOT EXISTS auto_blur_images BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE sessions ADD COLUMN IF NOT EXISTS id UUID NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS user_agent TEXT NOT NULL DEFAULT '';
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS device_label TEXT NOT NULL DEFAULT 'Web Browser';
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS last_active_at TIMESTAMPTZ NOT NULL DEFAULT now();
CREATE UNIQUE INDEX IF NOT EXISTS sessions_id_idx ON sessions (id);

CREATE TABLE IF NOT EXISTS recovery_keys (
  id         UUID PRIMARY KEY,
  user_id    UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  key_hash   TEXT NOT NULL,
  used_at    TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS recovery_keys_user_idx ON recovery_keys (user_id);

CREATE TABLE IF NOT EXISTS webauthn_credentials (
  id            UUID PRIMARY KEY,
  user_id       UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  credential_id TEXT NOT NULL UNIQUE,
  public_key    TEXT NOT NULL,
  sign_count    BIGINT NOT NULL DEFAULT 0,
  transports    TEXT[] NOT NULL DEFAULT '{}',
  label         TEXT NOT NULL DEFAULT 'Biometric Device',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS webauthn_credentials_user_idx ON webauthn_credentials (user_id);

CREATE TABLE IF NOT EXISTS webauthn_challenges (
  challenge  TEXT PRIMARY KEY,
  user_id    UUID REFERENCES users (id) ON DELETE CASCADE,
  kind       TEXT NOT NULL CHECK (kind IN ('register', 'authenticate')),
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS blocked_users (
  blocker_id UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  blocked_id UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (blocker_id, blocked_id)
);
CREATE INDEX IF NOT EXISTS blocked_users_blocked_idx ON blocked_users (blocked_id);

CREATE TABLE IF NOT EXISTS timelocked_messages (
  message_id    UUID PRIMARY KEY,
  chat_id       UUID NOT NULL REFERENCES chats (id) ON DELETE CASCADE,
  sender_id     UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  recipient_id  UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  envelope      JSONB NOT NULL,
  unlock_at     TIMESTAMPTZ NOT NULL,
  expires_at    TIMESTAMPTZ,
  opened_at     TIMESTAMPTZ,
  expired_at    TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS timelocked_recipient_idx ON timelocked_messages (recipient_id);
CREATE INDEX IF NOT EXISTS timelocked_sender_idx ON timelocked_messages (sender_id);
CREATE INDEX IF NOT EXISTS timelocked_expiry_idx ON timelocked_messages (expires_at) WHERE opened_at IS NULL AND expired_at IS NULL AND expires_at IS NOT NULL;
