CREATE TABLE IF NOT EXISTS buy_payment_proofs (
  id UUID PRIMARY KEY,
  order_id UUID NOT NULL UNIQUE REFERENCES orders(id),
  user_id UUID NOT NULL REFERENCES users(id),
  mime_type TEXT NOT NULL CHECK (mime_type IN ('image/jpeg','image/png')),
  ciphertext BYTEA NOT NULL,
  iv BYTEA NOT NULL,
  auth_tag BYTEA NOT NULL,
  content_sha256 TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
