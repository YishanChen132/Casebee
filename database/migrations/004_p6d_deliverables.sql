ALTER TABLE cases ADD COLUMN IF NOT EXISTS deliverables JSONB;
ALTER TABLE cases ADD COLUMN IF NOT EXISTS deliverables_source TEXT;

ALTER TABLE ai_extractions ADD COLUMN IF NOT EXISTS deliverables JSONB;
ALTER TABLE ai_extractions ADD COLUMN IF NOT EXISTS deliverables_source TEXT;
