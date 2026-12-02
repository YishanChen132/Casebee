DO $$
DECLARE
  table_name TEXT;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'customers', 'cases', 'messages', 'message_reply_status_history',
    'message_exclusion_rules', 'alerts', 'ai_extractions', 'ai_review_items',
    'ai_review_history', 'rag_examples', 'business_profiles', 'business_risk_scores', 'business_verification_attempts',
    'gmail_skipped_messages', 'platform_connections', 'line_webhook_events',
    'customer_identity_links', 'case_message_links', 'cross_platform_link_history'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ADD COLUMN IF NOT EXISTS workspace_id TEXT REFERENCES workspaces(id) ON DELETE RESTRICT DEFAULT current_setting(''casebee.workspace_id'', true)', table_name);
    EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON %I(workspace_id)', 'idx_' || table_name || '_workspace_id', table_name);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', 'workspace_isolation_' || table_name, table_name);
    EXECUTE format('CREATE POLICY %I ON %I USING (workspace_id = current_setting(''casebee.workspace_id'', true)) WITH CHECK (workspace_id = current_setting(''casebee.workspace_id'', true))', 'workspace_isolation_' || table_name, table_name);
  END LOOP;
END $$;

ALTER TABLE message_exclusion_rules DROP CONSTRAINT IF EXISTS message_exclusion_rules_platform_match_type_match_value_key;
CREATE UNIQUE INDEX IF NOT EXISTS idx_message_exclusion_rules_workspace_key
  ON message_exclusion_rules(workspace_id, platform, match_type, match_value)
  WHERE workspace_id IS NOT NULL;
