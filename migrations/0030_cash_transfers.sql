-- Money moved between the company's own accounts (cash, Vodafone Cash, InstaPay, bank). Not income and not an expense:
-- only the balance of each account changes. A fee, if any, is a normal expense in the cash book (fee_entry_id).
CREATE TABLE cash_transfers (
  id           TEXT PRIMARY KEY,
  company_id   TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  date         TEXT NOT NULL,
  from_method  TEXT NOT NULL CHECK (from_method IN ('cash','vf_cash','instapay','bank_transfer')),
  to_method    TEXT NOT NULL CHECK (to_method IN ('cash','vf_cash','instapay','bank_transfer')),
  amount       INTEGER NOT NULL CHECK (amount > 0),
  fee_entry_id TEXT,
  notes        TEXT,
  status       TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('posted','void')),
  created_by   TEXT REFERENCES users(id),
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK (from_method <> to_method),
  FOREIGN KEY (company_id, fee_entry_id) REFERENCES cash_entries(company_id, id)
);
CREATE INDEX cash_transfers_date ON cash_transfers(company_id, date);
