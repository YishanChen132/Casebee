ALTER TABLE platform_connections ADD COLUMN IF NOT EXISTS external_account_id TEXT;

ALTER TABLE customers ADD COLUMN IF NOT EXISTS connection_id TEXT REFERENCES platform_connections(id);
ALTER TABLE customers ADD COLUMN IF NOT EXISTS external_sender_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_customers_connection_sender ON customers(connection_id, external_sender_id);

ALTER TABLE messages ADD COLUMN IF NOT EXISTS connection_id TEXT REFERENCES platform_connections(id);
ALTER TABLE messages ADD COLUMN IF NOT EXISTS external_message_id TEXT;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS external_event_id TEXT;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS conversation_type TEXT;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS external_conversation_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_connection_external ON messages(connection_id, external_message_id);
CREATE INDEX IF NOT EXISTS idx_messages_connection_thread ON messages(connection_id, thread_id);

CREATE TABLE IF NOT EXISTS line_webhook_events (
  id BIGSERIAL PRIMARY KEY,
  connection_id TEXT NOT NULL REFERENCES platform_connections(id),
  external_event_id TEXT NOT NULL,
  external_message_id TEXT,
  event_type TEXT NOT NULL,
  conversation_type TEXT,
  external_conversation_id TEXT,
  sender_id TEXT,
  text_content TEXT,
  event_timestamp TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'received' CHECK (status IN ('received', 'processed', 'ignored', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_error TEXT,
  message_id TEXT REFERENCES messages(id),
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(connection_id, external_event_id),
  UNIQUE(connection_id, external_message_id)
);
CREATE INDEX IF NOT EXISTS idx_line_webhook_retry ON line_webhook_events(connection_id, next_attempt_at, id) WHERE status IN ('received', 'failed');
