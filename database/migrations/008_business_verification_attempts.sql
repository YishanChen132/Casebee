-- Forward-only audit. Historical profiles and scores are not reclassified.
CREATE TABLE IF NOT EXISTS business_verification_attempts (
  id text PRIMARY KEY,
  customer_id text NOT NULL REFERENCES customers(id),
  tax_id text NOT NULL CHECK (tax_id ~ '^[0-9]{8}$'),
  requested_provider text NOT NULL CHECK (requested_provider IN ('gcis', 'mock')),
  context jsonb NOT NULL DEFAULT '{}'::jsonb,
  outcome text NOT NULL CHECK (outcome IN ('success', 'not_found', 'error', 'not_queried', 'mock')),
  error_code text,
  request_occurred boolean NOT NULL,
  started_at timestamptz NOT NULL,
  completed_at timestamptz NOT NULL DEFAULT now(),
  profile_snapshot jsonb,
  risk_score_snapshot jsonb,
  retained boolean NOT NULL
);
CREATE INDEX IF NOT EXISTS business_verification_attempts_customer_time
  ON business_verification_attempts (customer_id, completed_at DESC, id DESC);
