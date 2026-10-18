ALTER TABLE ai_review_items ADD COLUMN IF NOT EXISTS extraction_id TEXT REFERENCES ai_extractions(id);
ALTER TABLE ai_review_items ADD COLUMN IF NOT EXISTS dedup_key TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_review_items_dedup_key ON ai_review_items (dedup_key);

ALTER TABLE ai_extractions ADD COLUMN IF NOT EXISTS event_source TEXT;
ALTER TABLE ai_extractions ADD COLUMN IF NOT EXISTS review_reason TEXT;
ALTER TABLE ai_extractions ADD COLUMN IF NOT EXISTS review_item_ids JSONB;
