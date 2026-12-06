BEGIN;

-- Extend bank_balances
ALTER TABLE bank_balances ADD COLUMN IF NOT EXISTS total_earned NUMERIC(10,2) NOT NULL DEFAULT 0;
ALTER TABLE bank_balances ADD COLUMN IF NOT EXISTS total_spent NUMERIC(10,2) NOT NULL DEFAULT 0;

-- Rename old bank_transactions
ALTER TABLE IF EXISTS bank_transactions RENAME TO bank_transactions_v1;

-- Create new bank_transactions (comprehensive)
CREATE TABLE IF NOT EXISTS bank_transactions (
  id                   SERIAL PRIMARY KEY,
  user_id              INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  transaction_type     TEXT NOT NULL CHECK (transaction_type IN ('earnings','expense','punishment')),
  amount               NUMERIC(10,2) NOT NULL,
  description          TEXT,
  status               TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','reversed','disputed','cancelled')),
  chore_id             INT REFERENCES chores(id) ON DELETE SET NULL,
  created_by_user_id   INT REFERENCES users(id) ON DELETE SET NULL,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  approved_by_user_id  INT REFERENCES users(id) ON DELETE SET NULL,
  approved_at          TIMESTAMPTZ,
  disputed_by_user_id  INT REFERENCES users(id) ON DELETE SET NULL,
  disputed_at          TIMESTAMPTZ,
  dispute_window_end   TIMESTAMPTZ,
  auto_approved        BOOLEAN NOT NULL DEFAULT FALSE,
  reversal_of_id       INT,
  archived             BOOLEAN NOT NULL DEFAULT FALSE,
  archived_month       VARCHAR(7)
);

-- Add self-referential FK after table creation
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='bank_transactions_reversal_of_id_fkey') THEN
    ALTER TABLE bank_transactions ADD CONSTRAINT bank_transactions_reversal_of_id_fkey FOREIGN KEY (reversal_of_id) REFERENCES bank_transactions(id) ON DELETE SET NULL;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_bank_tx_user     ON bank_transactions(user_id);
CREATE INDEX IF NOT EXISTS idx_bank_tx_status   ON bank_transactions(status);
CREATE INDEX IF NOT EXISTS idx_bank_tx_type     ON bank_transactions(transaction_type);
CREATE INDEX IF NOT EXISTS idx_bank_tx_created  ON bank_transactions(created_at);
CREATE INDEX IF NOT EXISTS idx_bank_tx_archived ON bank_transactions(archived, user_id);
CREATE INDEX IF NOT EXISTS idx_bank_tx_window   ON bank_transactions(dispute_window_end) WHERE status='pending' AND transaction_type='punishment';

-- Migrate old data
INSERT INTO bank_transactions
  (id, user_id, transaction_type, amount, description, status, chore_id, created_by_user_id, created_at)
SELECT
  id, user_id,
  CASE transaction_type WHEN 'earning' THEN 'earnings' WHEN 'adjustment' THEN 'earnings' ELSE 'expense' END,
  amount, description, 'approved', chore_id, user_id, created_at
FROM bank_transactions_v1
WHERE NOT EXISTS (SELECT 1 FROM bank_transactions bt WHERE bt.id = bank_transactions_v1.id);

-- Reset sequence
SELECT setval('bank_transactions_id_seq', GREATEST((SELECT COALESCE(MAX(id),0) FROM bank_transactions), 1));

-- Sync total_earned
UPDATE bank_balances bb SET
  total_earned = COALESCE((SELECT SUM(amount) FROM bank_transactions bt WHERE bt.user_id=bb.user_id AND bt.transaction_type='earnings' AND bt.status='approved'),0);

-- Drop old table
DROP TABLE IF EXISTS bank_transactions_v1;

-- Expense details
CREATE TABLE IF NOT EXISTS transaction_expenses (
  transaction_id             INT PRIMARY KEY REFERENCES bank_transactions(id) ON DELETE CASCADE,
  has_receipt                BOOLEAN NOT NULL DEFAULT FALSE,
  receipt_image_path         TEXT,
  no_receipt_penalty_applied BOOLEAN NOT NULL DEFAULT FALSE,
  penalty_amount             NUMERIC(10,2) NOT NULL DEFAULT 0,
  invoice_mode               TEXT NOT NULL DEFAULT 'simple' CHECK (invoice_mode IN ('simple','advanced')),
  invoice_items              JSONB
);

-- Punishment details
CREATE TABLE IF NOT EXISTS transaction_punishments (
  transaction_id  INT PRIMARY KEY REFERENCES bank_transactions(id) ON DELETE CASCADE,
  explanation     TEXT NOT NULL,
  dispute_status  TEXT NOT NULL DEFAULT 'none' CHECK (dispute_status IN ('none','disputed','resolved'))
);

-- Transaction notes
CREATE TABLE IF NOT EXISTS transaction_notes (
  id             SERIAL PRIMARY KEY,
  transaction_id INT NOT NULL REFERENCES bank_transactions(id) ON DELETE CASCADE,
  user_id        INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  note_text      TEXT NOT NULL,
  note_type      TEXT NOT NULL CHECK (note_type IN ('kid_question','parent_response','dispute_reason')),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_tx_notes_tx ON transaction_notes(transaction_id);

-- Transaction audit log
CREATE TABLE IF NOT EXISTS transaction_audit_log (
  id                 SERIAL PRIMARY KEY,
  transaction_id     INT REFERENCES bank_transactions(id) ON DELETE SET NULL,
  user_id            INT REFERENCES users(id) ON DELETE SET NULL,
  action_type        TEXT NOT NULL,
  action_description TEXT NOT NULL,
  old_value          JSONB,
  new_value          JSONB,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_tx_audit_tx ON transaction_audit_log(transaction_id);

-- Monthly statements
CREATE TABLE IF NOT EXISTS monthly_statements (
  id              SERIAL PRIMARY KEY,
  user_id         INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  year            INT NOT NULL,
  month           INT NOT NULL,
  pdf_path        TEXT,
  opening_balance NUMERIC(10,2) NOT NULL DEFAULT 0,
  closing_balance NUMERIC(10,2) NOT NULL DEFAULT 0,
  total_earned    NUMERIC(10,2) NOT NULL DEFAULT 0,
  total_spent     NUMERIC(10,2) NOT NULL DEFAULT 0,
  generated_at    TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(user_id, year, month)
);

COMMIT;
