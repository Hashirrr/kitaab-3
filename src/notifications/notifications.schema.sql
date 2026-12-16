-- The notifications table already exists (id, user_id, type, data, read_at, created_at).
-- Run this once to add what the app needs.
-- title and description are stored ready to display, so push and the app show the same text.
-- The app also expects is_dismissed BOOLEAN NOT NULL DEFAULT FALSE (added separately). Dismissing
-- hides a row without deleting it, so the same recommendation (data.key) is never sent again.
ALTER TABLE notifications
  ADD COLUMN title TEXT NOT NULL DEFAULT '',
  ADD COLUMN description TEXT NOT NULL DEFAULT '';

ALTER TABLE notifications
  ALTER COLUMN title DROP DEFAULT,
  ALTER COLUMN description DROP DEFAULT;

-- The list: a user's visible notifications, newest first. Run after is_dismissed exists.
CREATE INDEX notifications_user_created_idx
  ON notifications (user_id, created_at DESC)
  WHERE is_dismissed = FALSE;

-- Used to skip a recommendation the user was already sent.
CREATE INDEX notifications_user_type_key_idx
  ON notifications (user_id, type, (data ->> 'key'));
