ALTER TABLE users ADD COLUMN stealth_mode BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE media_blobs ADD COLUMN view_once BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE media_views (
  media_id UUID NOT NULL REFERENCES media_blobs (id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  PRIMARY KEY (media_id, user_id)
);
