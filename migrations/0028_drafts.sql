-- 0028: unfinished forms, saved while they are typed. A draft belongs to the person who started it, has no
-- number and touches nothing: no stock, no balances, no reports. It goes when the form is posted or deleted.
CREATE TABLE drafts (
  id         TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,
  ref_id     TEXT,                 -- the posted document being changed, if any
  title      TEXT NOT NULL,
  data       TEXT NOT NULL,        -- what was typed (JSON)
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_drafts_owner ON drafts(company_id, user_id, updated_at);
