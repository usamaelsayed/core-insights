-- Invitations: the owner invites someone by email or phone with a role.
-- The invite link carries a random token; only its SHA-256 hash is stored.
CREATE TABLE invitations (
  id          TEXT PRIMARY KEY,
  company_id  TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  token_hash  TEXT NOT NULL UNIQUE,
  email       TEXT,
  phone       TEXT,
  role        TEXT NOT NULL CHECK (role IN ('owner','accountant','sales_manager','rep','warehouse','viewer')),
  rep_id      TEXT,
  invited_by  TEXT NOT NULL REFERENCES users(id),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  expires_at  TEXT NOT NULL,
  accepted_at TEXT,
  accepted_by TEXT REFERENCES users(id),
  revoked_at  TEXT,
  FOREIGN KEY (company_id, rep_id) REFERENCES reps(company_id, id),
  CHECK (email IS NOT NULL OR phone IS NOT NULL),
  CHECK (role <> 'rep' OR rep_id IS NOT NULL)
);
CREATE INDEX invitations_company ON invitations(company_id, created_at);

-- At most one open invitation per person per company.
CREATE UNIQUE INDEX invitations_open_email ON invitations(company_id, email)
  WHERE email IS NOT NULL AND accepted_at IS NULL AND revoked_at IS NULL;
CREATE UNIQUE INDEX invitations_open_phone ON invitations(company_id, phone)
  WHERE phone IS NOT NULL AND accepted_at IS NULL AND revoked_at IS NULL;
