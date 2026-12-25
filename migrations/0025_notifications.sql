-- 0025: notifications. Every notice is kept for the bell in the app; devices that turned push on get it too.
CREATE TABLE notifications (
  id         TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,           -- approval, result, transfer, plan, cheque, stock
  title      TEXT NOT NULL,
  body       TEXT NOT NULL,
  link       TEXT NOT NULL,           -- page inside the company, e.g. my-stock
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  read_at    TEXT
);
CREATE INDEX notifications_user ON notifications(company_id, user_id, created_at);

-- One row per phone or browser. Tied to the sign-in: signing out (or a password reset) stops its push.
CREATE TABLE push_subscriptions (
  endpoint   TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  p256dh     TEXT NOT NULL,
  auth       TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX push_user ON push_subscriptions(user_id);
CREATE INDEX push_session ON push_subscriptions(session_id);

-- Kinds a member does not want pushed (they still show in the bell).
CREATE TABLE notification_mutes (
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,
  PRIMARY KEY (company_id, user_id, kind)
);

-- What the morning check already told (low product, expiring batch, cheque), so it speaks once.
CREATE TABLE notice_state (
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  key        TEXT NOT NULL,
  PRIMARY KEY (company_id, key)
);

-- Requests: was the approver told, was the requester told. Everything before today counts as told.
ALTER TABLE approval_requests ADD COLUMN asked_notified INTEGER NOT NULL DEFAULT 0;
ALTER TABLE approval_requests ADD COLUMN result_notified INTEGER NOT NULL DEFAULT 0;
UPDATE approval_requests SET asked_notified = 1, result_notified = CASE WHEN status = 'pending' THEN 0 ELSE 1 END;
