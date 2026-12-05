-- Auth support: login throttling and session cleanup.

-- Failed login attempts per identifier (email or phone), used to lock an
-- account for 15 minutes after 10 failures.
CREATE TABLE login_attempts (
  identifier   TEXT PRIMARY KEY,
  failures     INTEGER NOT NULL DEFAULT 0,
  window_start TEXT NOT NULL,
  locked_until TEXT
);

CREATE INDEX sessions_expires ON sessions(expires_at);
