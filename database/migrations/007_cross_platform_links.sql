CREATE TABLE IF NOT EXISTS customer_identity_links (
  id TEXT PRIMARY KEY,
  identity_key TEXT NOT NULL,
  source_message_id TEXT NOT NULL REFERENCES messages(id),
  identity_platform TEXT NOT NULL,
  identity_connection_id TEXT REFERENCES platform_connections(id),
  identity_sender_id TEXT NOT NULL,
  original_customer_id TEXT REFERENCES customers(id),
  target_customer_id TEXT NOT NULL REFERENCES customers(id),
  active BOOLEAN NOT NULL DEFAULT true,
  version INTEGER NOT NULL DEFAULT 1,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  activated_by TEXT NOT NULL,
  activated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_by TEXT,
  revoked_at TIMESTAMPTZ,
  UNIQUE(identity_key,target_customer_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_customer_identity_link_active ON customer_identity_links(identity_key) WHERE active;

CREATE TABLE IF NOT EXISTS case_message_links (
  id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL REFERENCES messages(id),
  original_case_id TEXT REFERENCES cases(id),
  target_case_id TEXT NOT NULL REFERENCES cases(id),
  active BOOLEAN NOT NULL DEFAULT true,
  version INTEGER NOT NULL DEFAULT 1,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  activated_by TEXT NOT NULL,
  activated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_by TEXT,
  revoked_at TIMESTAMPTZ,
  UNIQUE(message_id,target_case_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_case_message_link_active ON case_message_links(message_id) WHERE active;

CREATE TABLE IF NOT EXISTS cross_platform_link_history (
  id TEXT PRIMARY KEY,
  identity_link_id TEXT REFERENCES customer_identity_links(id),
  case_link_id TEXT REFERENCES case_message_links(id),
  action TEXT NOT NULL CHECK(action IN ('linked','unlinked','proposed')),
  actor TEXT NOT NULL,
  version INTEGER NOT NULL,
  details JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK(num_nonnulls(identity_link_id,case_link_id)=1)
);

ALTER TABLE ai_extractions ADD COLUMN IF NOT EXISTS analysis_case_id TEXT REFERENCES cases(id);
ALTER TABLE ai_extractions ADD COLUMN IF NOT EXISTS case_message_link_id TEXT REFERENCES case_message_links(id);
ALTER TABLE ai_review_items ADD COLUMN IF NOT EXISTS context_active BOOLEAN;
ALTER TABLE ai_review_items ADD COLUMN IF NOT EXISTS context_link_id TEXT REFERENCES case_message_links(id);
