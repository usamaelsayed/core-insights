-- What every printout carries: the company stamp (printed on request) and a
-- letterhead used as the page background, with the space it keeps at the top
-- and bottom of each page. Images are data URLs.
CREATE TABLE print_assets (
  company_id   TEXT PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
  stamp        TEXT,
  letterhead   TEXT,
  top_mm       INTEGER NOT NULL DEFAULT 40 CHECK (top_mm BETWEEN 0 AND 120),
  bottom_mm    INTEGER NOT NULL DEFAULT 30 CHECK (bottom_mm BETWEEN 0 AND 120),
  updated_by   TEXT REFERENCES users(id),
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
