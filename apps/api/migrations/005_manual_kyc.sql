ALTER TABLE kyc_cases
  DROP CONSTRAINT IF EXISTS kyc_cases_status_check;

ALTER TABLE kyc_cases
  ADD CONSTRAINT kyc_cases_status_check
  CHECK (status IN ('DRAFT','PENDING','IN_REVIEW','VERIFIED','REJECTED','EXPIRED'));

ALTER TABLE kyc_cases
  ADD COLUMN IF NOT EXISTS document_type TEXT,
  ADD COLUMN IF NOT EXISTS private_data_ciphertext BYTEA,
  ADD COLUMN IF NOT EXISTS private_data_iv BYTEA,
  ADD COLUMN IF NOT EXISTS private_data_auth_tag BYTEA,
  ADD COLUMN IF NOT EXISTS consent_version TEXT,
  ADD COLUMN IF NOT EXISTS consented_at TIMESTAMPTZ;

UPDATE kyc_cases
SET status='REJECTED',decision_reason='Dossier antérieur incomplet : veuillez soumettre à nouveau vos justificatifs.',reviewed_at=now()
WHERE status IN ('PENDING','IN_REVIEW')
  AND (private_data_ciphertext IS NULL OR private_data_iv IS NULL OR private_data_auth_tag IS NULL);

CREATE TABLE IF NOT EXISTS kyc_documents (
  id UUID PRIMARY KEY,
  case_id UUID NOT NULL REFERENCES kyc_cases(id) ON DELETE CASCADE,
  document_type TEXT NOT NULL CHECK (document_type IN ('ID_FRONT','ID_BACK','SELFIE')),
  mime_type TEXT NOT NULL CHECK (mime_type IN ('image/jpeg','image/png')),
  ciphertext BYTEA NOT NULL,
  iv BYTEA NOT NULL,
  auth_tag BYTEA NOT NULL,
  content_sha256 TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(case_id, document_type)
);
CREATE INDEX IF NOT EXISTS kyc_documents_case_idx ON kyc_documents(case_id, created_at);

CREATE INDEX IF NOT EXISTS kyc_cases_latest_user_idx ON kyc_cases(user_id, created_at DESC);
