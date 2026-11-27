-- Relay View schema v1
-- The relay stores ciphertext envelopes only. No plaintext, no key material.

CREATE TABLE users (
  id            UUID PRIMARY KEY,
  username      TEXT NOT NULL,               -- lowercase [a-z0-9_]{3,20}, enforced in app
  password_hash TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_username_unique ON users (username);

CREATE TABLE key_bundles (
  account_id UUID PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  bundle     JSONB NOT NULL,                 -- PublicKeyBundle incl. binding signature
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE sessions (
  token_hash BYTEA PRIMARY KEY,              -- sha256 of the opaque cookie token
  user_id    UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX sessions_user_idx ON sessions (user_id);

CREATE TABLE invites (
  token_hash BYTEA PRIMARY KEY,              -- sha256 of the invite token; raw token never stored
  inviter_id UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  used_at    TIMESTAMPTZ,
  used_by    UUID REFERENCES users (id)
);

CREATE TABLE chats (
  id         UUID PRIMARY KEY,
  user_a     UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,  -- canonical: user_a < user_b
  user_b     UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX chats_pair_unique ON chats (user_a, user_b);

-- Active queue: ciphertext awaiting first delivery. Rows leave this table
-- only inside the same transaction that commits the terminal status record.
CREATE TABLE queue_messages (
  message_id   UUID PRIMARY KEY,             -- stable client-generated id; dedupe key
  chat_id      UUID NOT NULL REFERENCES chats (id) ON DELETE CASCADE,
  sender_id    UUID NOT NULL REFERENCES users (id),
  recipient_id UUID NOT NULL REFERENCES users (id),
  envelope     JSONB NOT NULL,               -- opaque ciphertext envelope
  accepted_at  TIMESTAMPTZ NOT NULL DEFAULT now(),  -- relay's own acceptance clock
  expires_at   TIMESTAMPTZ NOT NULL
);
CREATE INDEX queue_recipient_idx ON queue_messages (recipient_id);
CREATE INDEX queue_expiry_idx ON queue_messages (expires_at);

-- Terminal status records. Kept separate from the active queue and purged
-- after the retention window. No ciphertext is ever stored here.
CREATE TABLE message_status (
  message_id         UUID PRIMARY KEY,
  chat_id            UUID NOT NULL,
  sender_id          UUID NOT NULL,
  recipient_id       UUID NOT NULL,
  state              TEXT NOT NULL CHECK (state IN ('delivered', 'expired')),
  accepted_at        TIMESTAMPTZ NOT NULL,
  cleared_at         TIMESTAMPTZ NOT NULL,
  recipient_saved_at TIMESTAMPTZ,            -- set for delivered only
  purge_after        TIMESTAMPTZ NOT NULL
);
CREATE INDEX status_purge_idx ON message_status (purge_after);

CREATE TABLE schema_migrations (
  id TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
