ALTER TABLE platform_connections DROP CONSTRAINT IF EXISTS platform_connections_platform_key;
ALTER TABLE platform_connections ADD COLUMN IF NOT EXISTS provider_account_subject TEXT;
ALTER TABLE platform_connections ADD COLUMN IF NOT EXISTS access_token_encrypted TEXT;
ALTER TABLE platform_connections ADD COLUMN IF NOT EXISTS refresh_token_encrypted TEXT;
ALTER TABLE platform_connections ADD COLUMN IF NOT EXISTS channel_secret_encrypted TEXT;
ALTER TABLE platform_connections ADD COLUMN IF NOT EXISTS last_error TEXT;
ALTER TABLE platform_connections ADD COLUMN IF NOT EXISTS disabled_at TIMESTAMPTZ;
CREATE UNIQUE INDEX IF NOT EXISTS idx_platform_connections_workspace_provider
  ON platform_connections(workspace_id, platform, provider_account_subject)
  WHERE workspace_id IS NOT NULL AND provider_account_subject IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_platform_connections_workspace_platform
  ON platform_connections(workspace_id, platform);

ALTER TABLE gmail_skipped_messages ADD COLUMN IF NOT EXISTS connection_id TEXT REFERENCES platform_connections(id);
ALTER TABLE gmail_skipped_messages DROP CONSTRAINT IF EXISTS gmail_skipped_messages_gmail_message_id_key;
CREATE UNIQUE INDEX IF NOT EXISTS idx_gmail_skipped_connection_message
  ON gmail_skipped_messages(connection_id, gmail_message_id)
  WHERE connection_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS integration_oauth_states (
  state_hash TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  code_verifier_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_integration_oauth_states_expiry ON integration_oauth_states(expires_at);

CREATE TABLE IF NOT EXISTS integration_connection_routes (
  connection_id TEXT PRIMARY KEY REFERENCES platform_connections(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  external_account_subject TEXT NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
  channel_secret_encrypted TEXT,
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(provider, external_account_subject)
);

CREATE TABLE IF NOT EXISTS integration_sync_jobs (
  connection_id TEXT PRIMARY KEY REFERENCES platform_connections(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
  enabled BOOLEAN NOT NULL DEFAULT true,
  next_run_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_started_at TIMESTAMPTZ,
  last_finished_at TIMESTAMPTZ,
  last_error TEXT,
  attempts INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_integration_sync_jobs_due ON integration_sync_jobs(enabled, next_run_at);
