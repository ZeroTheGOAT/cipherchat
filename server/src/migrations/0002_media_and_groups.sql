-- CipherChat schema v2: encrypted media blobs + E2EE group chats (Sender Keys)
-- Server stores ciphertext blobs, group membership, and pairwise-wrapped sender keys only.

CREATE TABLE groups (
  id         UUID PRIMARY KEY,
  name       TEXT NOT NULL,
  created_by UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE group_members (
  group_id  UUID NOT NULL REFERENCES groups (id) ON DELETE CASCADE,
  user_id   UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  role      TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member')),
  joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (group_id, user_id)
);
CREATE INDEX group_members_user_idx ON group_members (user_id);

CREATE TABLE group_sender_keys (
  group_id     UUID NOT NULL REFERENCES groups (id) ON DELETE CASCADE,
  sender_id    UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  recipient_id UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  key_version  INTEGER NOT NULL,
  iv_b64       TEXT NOT NULL,
  ct_b64       TEXT NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (group_id, sender_id, recipient_id, key_version)
);
CREATE INDEX group_sender_keys_recipient_idx ON group_sender_keys (group_id, recipient_id);

CREATE TABLE group_queue_messages (
  message_id   UUID NOT NULL,
  group_id     UUID NOT NULL REFERENCES groups (id) ON DELETE CASCADE,
  sender_id    UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  recipient_id UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  key_version  INTEGER NOT NULL,
  envelope     JSONB NOT NULL,
  accepted_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at   TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (message_id, recipient_id)
);
CREATE INDEX group_queue_recipient_idx ON group_queue_messages (recipient_id);

CREATE TABLE media_blobs (
  id          UUID PRIMARY KEY,
  uploader_id UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  chat_id     UUID REFERENCES chats (id) ON DELETE CASCADE,
  group_id    UUID REFERENCES groups (id) ON DELETE CASCADE,
  ciphertext  BYTEA NOT NULL,
  byte_length INTEGER NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX media_blobs_chat_idx ON media_blobs (chat_id);
CREATE INDEX media_blobs_group_idx ON media_blobs (group_id);
