ALTER TABLE referrals
  ADD COLUMN IF NOT EXISTS signup_reward NUMERIC(78,0) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS operation_reward NUMERIC(78,0) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS qualified_order_id UUID REFERENCES orders(id),
  ADD COLUMN IF NOT EXISTS qualified_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS referrals_code_idx ON referrals(code, created_at DESC);
