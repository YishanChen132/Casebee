import {randomUUID} from 'node:crypto';
import {normalizeDeliverables} from '@casebee/shared';
import type {AiExtraction, ReviewEventSource, ThreadAwareExtractionResult} from '@casebee/shared';
import {pool} from '../db/pool.js';

export async function createAiExtraction(messageId: string, extraction: AiExtraction, modelName = 'rule-based-mvp', metadata?: {overallConfidence?: number; fieldConfidence?: Record<string, number>; warnings?: string[]; threadContext?: ThreadAwareExtractionResult; eventSource?: ReviewEventSource}) {
  const threadContext = metadata?.threadContext;
  const result = await pool.query(
    `INSERT INTO ai_extractions (id, message_id, client_name, project_item, quote_amount, expected_deadline, submission_deadline, publish_deadline, deliverables, deliverables_source, next_action, next_action_source, required_materials, provided_materials, intent, case_status, missing_fields, summary, suggested_reply, model_name, overall_confidence, field_confidence, warnings, extracted_fields, inherited_fields, changed_fields, cleared_fields, field_sources, conflicting_fields, needs_human_review, review_status, event_source, review_reason)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12, $13::jsonb, $14::jsonb, $15, $16, $17::jsonb, $18, $19, $20, $21, $22::jsonb, $23::jsonb, $24::jsonb, $25::jsonb, $26::jsonb, $27::jsonb, $28::jsonb, $29::jsonb, $30, $31, $32, $33)
      RETURNING *`,
    [
      `extract-${randomUUID()}`,
      messageId,
      extraction.clientName,
      extraction.projectItem,
      extraction.quoteAmount,
      extraction.expectedDeadline,
      extraction.submissionDeadline,
      extraction.publishDeadline,
      extraction.deliverables === null ? null : JSON.stringify(normalizeDeliverables(extraction.deliverables)),
      extraction.deliverablesSource,
      extraction.nextAction,
      extraction.nextActionSource,
      JSON.stringify(extraction.requiredMaterials),
      JSON.stringify(extraction.providedMaterials),
      extraction.intent,
      extraction.caseStatus,
      JSON.stringify(extraction.missingFields),
      extraction.summary,
      extraction.suggestedReply,
      modelName,
      metadata?.overallConfidence ?? null,
      JSON.stringify(metadata?.fieldConfidence ?? {}),
      JSON.stringify(metadata?.warnings ?? []),
      JSON.stringify(threadContext?.extractedFields ?? {}),
      JSON.stringify(threadContext?.inheritedFields ?? {}),
      JSON.stringify(threadContext?.changedFields ?? {}),
      JSON.stringify(threadContext?.clearedFields ?? {}),
      JSON.stringify(threadContext?.fieldSources ?? {}),
      JSON.stringify(threadContext?.conflictingFields ?? []),
      false,
      'none',
      metadata?.eventSource ?? null,
      metadata?.eventSource ? 'awaiting_coordination' : null,
    ],
  );

  return result.rows[0];
}

export async function markExtractionReviewFailure(extractionId: string, reason: string) {
  await pool.query('UPDATE ai_extractions SET review_reason=$2 WHERE id=$1', [extractionId, reason]);
}
