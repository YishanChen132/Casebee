ALTER TABLE integration_oauth_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE integration_oauth_states FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS workspace_isolation_integration_oauth_states ON integration_oauth_states;
CREATE POLICY workspace_isolation_integration_oauth_states ON integration_oauth_states
  USING (workspace_id = current_setting('casebee.workspace_id', true))
  WITH CHECK (workspace_id = current_setting('casebee.workspace_id', true));

ALTER TABLE platform_connections ADD COLUMN IF NOT EXISTS gmail_sync_cursor JSONB;
