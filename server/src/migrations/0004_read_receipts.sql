ALTER TABLE message_status ADD COLUMN read_at TIMESTAMPTZ;
CREATE INDEX status_read_chat_idx ON message_status (chat_id, sender_id) WHERE read_at IS NOT NULL;
