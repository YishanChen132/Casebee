import {createHash, randomUUID} from 'node:crypto';
import {normalizeDeliverables} from '@casebee/shared';
import type {AiReviewHistoryItem, AiReviewItem, ReviewEventSource, ThreadAwareField, ThreadFieldConflict} from '@casebee/shared';
import type {PoolClient} from 'pg';
import {pool} from '../db/pool.js';
import {mapAlert} from './mappers.js';

const columns: Partial<Record<ThreadAwareField, string>> = {
  projectItem: 'project_item', quoteAmount: 'quote_amount', expectedDeadline: 'expected_deadline',
  submissionDeadline: 'submission_deadline', publishDeadline: 'publish_deadline', nextAction: 'next_action',
  deliverables: 'deliverables', caseStatus: 'status', missingFields: 'missing_fields',
};

// JSONB equality and the key both preserve null, [], scalar types and array order.
export function canonicalReviewValue(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalReviewValue).join(',')}]`;
  if (typeof value === 'object') return `{${Object.keys(value as object).sort().map((key) => `${JSON.stringify(key)}:${canonicalReviewValue((value as Record<string, unknown>)[key])}`).join(',')}}`;
  if (typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) return JSON.stringify(value);
  throw new Error('Invalid review JSON value');
}

export function reviewDedupKey(caseId: string, messageId: string, field: ThreadAwareField, suggestedValue: unknown) {
  return createHash('sha256').update(canonicalReviewValue([caseId, messageId, field, suggestedValue])).digest('hex');
}

export class ReviewConflictError extends Error {}

export async function findDecidedReviewFields(caseId: string): Promise<ThreadAwareField[]> {
  const result = await pool.query("SELECT DISTINCT field FROM ai_review_items WHERE case_id=$1 AND status IN ('applied','kept','edited')", [caseId]);
  return result.rows.map((row) => row.field as ThreadAwareField);
}

// Aliases r/c are required by callers. Unknown fields are never actionable.
export const activeReviewPredicate = `r.status = 'pending' AND c.excluded_at IS NULL AND COALESCE((to_jsonb(r)->>'context_active')::boolean,true) AND COALESCE(r.existing_value, 'null'::jsonb) IS NOT DISTINCT FROM CASE r.field ${Object.entries(columns).map(([field, column]) => `WHEN '${field}' THEN COALESCE(to_jsonb(c)->'${column}', 'null'::jsonb)`).join(' ')} ELSE NULL END`;

function mapReviewItem(row: Record<string, unknown>): AiReviewItem {
  return {
    id: String(row.id), messageId: String(row.message_id), caseId: String(row.case_id),
    alertId: row.alert_id ? String(row.alert_id) : null,
    extractionId: row.extraction_id ? String(row.extraction_id) : null,
    dedupKey: row.dedup_key ? String(row.dedup_key) : null,
    isStale: row.status === 'pending' && row.actionable === false,
    ...(row.context_link_id !== undefined ? {contextLinkId: row.context_link_id ? String(row.context_link_id) : null} : {}),
    field: row.field as ThreadAwareField, existingValue: row.existing_value, suggestedValue: row.suggested_value,
    source: row.source as AiReviewItem['source'], isConflict: row.is_conflict === true,
    status: row.status as AiReviewItem['status'],
    resolvedAt: row.resolved_at ? new Date(String(row.resolved_at)).toISOString() : null,
    createdAt: new Date(String(row.created_at)).toISOString(),
  };
}

function mapHistory(row: Record<string, unknown>): AiReviewHistoryItem {
  return {
    id: String(row.id), reviewItemId: String(row.review_item_id), messageId: String(row.message_id),
    caseId: String(row.case_id), field: row.field as ThreadAwareField, action: row.action as AiReviewHistoryItem['action'],
    previousValue: row.previous_value, suggestedValue: row.suggested_value, finalValue: row.final_value,
    actor: String(row.actor), createdAt: new Date(String(row.created_at)).toISOString(),
  };
}

async function syncReviewState(client: PoolClient, caseId: string) {
  const active = await client.query(`SELECT r.id,r.alert_id FROM ai_review_items r JOIN cases c ON c.id=r.case_id WHERE r.case_id=$1 AND ${activeReviewPredicate}`, [caseId]);
  if (active.rows.length > 0) {
    const open = await client.query("SELECT a.id FROM alerts a WHERE a.case_id=$1 AND a.type='needs_human_review' AND a.resolved_at IS NULL AND EXISTS (SELECT 1 FROM ai_review_items r WHERE r.alert_id=a.id) ORDER BY a.created_at LIMIT 1", [caseId]);
    const alertId = open.rows[0]?.id ?? (await client.query(`INSERT INTO alerts(id,case_id,type,title,message,severity)
      VALUES ($1,$2,'needs_human_review','AI field conflict requires review','Compare current values and proposed changes before applying.','warning') RETURNING id`, [`alert-${randomUUID()}`, caseId])).rows[0].id;
    await client.query('UPDATE ai_review_items SET alert_id=$2 WHERE id=ANY($1::text[]) AND alert_id IS DISTINCT FROM $2', [active.rows.map((row) => row.id), alertId]);
    const superseded = active.rows.map((row) => row.alert_id).filter((id) => id && id !== alertId);
    await client.query(`UPDATE alerts a SET resolved_at=COALESCE(a.resolved_at,now()) WHERE a.case_id=$1 AND a.id=ANY($2::text[])
      AND a.type='needs_human_review' AND NOT EXISTS (SELECT 1 FROM ai_review_items r JOIN cases c ON c.id=r.case_id WHERE r.alert_id=a.id AND ${activeReviewPredicate})`, [caseId, superseded]);
  }
  // Only lifecycle-linked extractions are updated; conflict evidence is immutable.
  await client.query(`UPDATE ai_extractions e SET
    needs_human_review = EXISTS (SELECT 1 FROM ai_review_items r JOIN cases c ON c.id=r.case_id
      WHERE r.id IN (SELECT jsonb_array_elements_text(COALESCE(e.review_item_ids, '[]'::jsonb))) AND ${activeReviewPredicate}),
    review_status = CASE WHEN EXISTS (SELECT 1 FROM ai_review_items r JOIN cases c ON c.id=r.case_id
      WHERE r.id IN (SELECT jsonb_array_elements_text(COALESCE(e.review_item_ids, '[]'::jsonb))) AND ${activeReviewPredicate}) THEN 'pending'
      WHEN EXISTS (SELECT 1 FROM ai_review_items r WHERE r.id IN (SELECT jsonb_array_elements_text(COALESCE(e.review_item_ids, '[]'::jsonb))) AND r.status <> 'pending') THEN 'resolved' ELSE 'none' END
    WHERE e.review_item_ids IS NOT NULL AND EXISTS (SELECT 1 FROM messages m WHERE m.id=e.message_id AND COALESCE(to_jsonb(e)->>'analysis_case_id',m.case_id)=$1)`, [caseId]);
  await client.query(`UPDATE alerts a SET resolved_at=COALESCE(a.resolved_at, now())
    WHERE a.case_id=$1 AND a.type='needs_human_review' AND a.resolved_at IS NULL
    AND EXISTS (SELECT 1 FROM ai_review_items linked WHERE linked.alert_id=a.id)
    AND NOT EXISTS (SELECT 1 FROM ai_review_items r JOIN cases c ON c.id=r.case_id WHERE r.case_id=$1 AND ${activeReviewPredicate})`, [caseId]);
}

export async function refreshCaseReviewState(caseId: string) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT id FROM cases WHERE id=$1 FOR UPDATE', [caseId]);
    await syncReviewState(client, caseId);
    await client.query('COMMIT');
  } catch (error) {await client.query('ROLLBACK'); throw error;} finally {client.release();}
}

export async function reconcileReviewItems(input: {messageId: string; caseId: string; extractionId: string; eventSource: ReviewEventSource; conflicts: ThreadFieldConflict[]}) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Use the same lock order in coordination and decisions, including legacy-null keys.
    const locked = await client.query('SELECT * FROM cases WHERE id=$1 AND excluded_at IS NULL FOR UPDATE', [input.caseId]);
    if (!locked.rows[0]) throw new ReviewConflictError('Case is unavailable for review');
    const extraction = await client.query("SELECT e.id,(m.case_id=$3) AS primary_case_match,to_jsonb(e)->>'analysis_case_id' AS analysis_case_id,to_jsonb(e)->>'case_message_link_id' AS context_link_id FROM ai_extractions e JOIN messages m ON m.id=e.message_id WHERE e.id=$1 AND e.message_id=$2", [input.extractionId, input.messageId, input.caseId]);
    if (!extraction.rows[0]) throw new Error('Review extraction/message/case mismatch');
    const contextLinkId = extraction.rows[0].context_link_id as string | null;
    if (contextLinkId) {
      const link = await client.query('SELECT id FROM case_message_links WHERE id=$1 AND message_id=$2 AND target_case_id=$3 AND active', [contextLinkId, input.messageId, input.caseId]);
      if (!link.rows[0] || extraction.rows[0].analysis_case_id !== input.caseId) throw new ReviewConflictError('Linked analysis context is unavailable');
    } else if (!extraction.rows[0].primary_case_match) throw new Error('Review extraction/message/case mismatch');
    const currentCase = locked.rows[0];
    const existing = await client.query('SELECT * FROM ai_review_items WHERE case_id=$1 AND message_id=$2 ORDER BY created_at, id FOR UPDATE', [input.caseId, input.messageId]);
    let created = false;
    for (const conflict of input.conflicts) {
      const column = columns[conflict.field];
      if (!column) continue;
      const canonical = canonicalReviewValue(conflict.extracted);
      // Include legacy rows without changing their nullable provenance or prior decisions.
      if (existing.rows.some((row) => row.field === conflict.field && canonicalReviewValue(row.suggested_value) === canonical)) continue;
      if (input.eventSource === 'reanalysis') continue;
      if (canonicalReviewValue(currentCase[column] ?? null) !== canonicalReviewValue(conflict.existing)) continue;
      const result = await client.query(`INSERT INTO ai_review_items
        (id,message_id,case_id,extraction_id,dedup_key,field,existing_value,suggested_value,source,is_conflict,status)
        VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,'conflict',true,'pending')
        ON CONFLICT (dedup_key) DO NOTHING RETURNING *`,
      [`review-${randomUUID()}`, input.messageId, input.caseId, input.extractionId,
        reviewDedupKey(input.caseId, input.messageId, conflict.field, conflict.extracted), conflict.field,
        JSON.stringify(conflict.existing), JSON.stringify(conflict.extracted)]);
      if (result.rows[0]) {
        if (contextLinkId) await client.query('UPDATE ai_review_items SET context_link_id=$2,context_active=true WHERE id=$1', [result.rows[0].id, contextLinkId]);
        existing.rows.push(result.rows[0]); created = true;
      }
    }
    const items = await client.query(`SELECT r.*, (${activeReviewPredicate}) AS actionable FROM ai_review_items r JOIN cases c ON c.id=r.case_id WHERE r.case_id=$1 AND r.message_id=$2 ORDER BY r.created_at,r.id`, [input.caseId, input.messageId]);
    const pending = items.rows.filter((row) => row.actionable);
    const reason = pending.length > 0 ? (created ? 'new_message_conflict' : 'existing_pending_review')
      : items.rows.some((row) => row.status !== 'pending') ? 'existing_decision'
      : items.rows.length > 0 ? 'stale_review'
      : input.conflicts.length > 0 ? (input.eventSource === 'reanalysis' ? 'historical_difference' : 'stale_analysis_baseline') : 'no_conflict';
    await client.query('UPDATE ai_extractions SET event_source=$2,review_reason=$3,review_item_ids=$4::jsonb WHERE id=$1', [input.extractionId, input.eventSource, reason, JSON.stringify(items.rows.map((row) => row.id))]);
    await syncReviewState(client, input.caseId);
    const synced = await client.query(`SELECT r.*, (${activeReviewPredicate}) AS actionable FROM ai_review_items r JOIN cases c ON c.id=r.case_id WHERE r.case_id=$1 AND r.message_id=$2 ORDER BY r.created_at,r.id`, [input.caseId, input.messageId]);
    const alerts = await client.query('SELECT * FROM alerts WHERE id=ANY($1::text[]) AND resolved_at IS NULL', [synced.rows.filter((row) => row.actionable).map((row) => row.alert_id)]);
    await client.query('COMMIT');
    return {items: synced.rows.map(mapReviewItem), alerts: alerts.rows.map(mapAlert), needsHumanReview: pending.length > 0, reason};
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {client.release();}
}

export async function findReviewItemsByMessageId(messageId: string): Promise<AiReviewItem[]> {
  const result = await pool.query(`SELECT r.*, (${activeReviewPredicate}) AS actionable FROM ai_review_items r JOIN cases c ON c.id=r.case_id WHERE r.message_id=$1 ORDER BY r.created_at,r.id`, [messageId]);
  return result.rows.map(mapReviewItem);
}

export async function findReviewHistoryByMessageId(messageId: string): Promise<AiReviewHistoryItem[]> {
  const result = await pool.query('SELECT * FROM ai_review_history WHERE message_id=$1 ORDER BY created_at DESC', [messageId]);
  return result.rows.map(mapHistory);
}

export async function resolveReviewItem(id: string, action: 'apply' | 'keep' | 'edit', manualValue?: unknown, actor = 'local-user'): Promise<{item: AiReviewItem; history: AiReviewHistoryItem} | null> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const lookup = await client.query('SELECT case_id FROM ai_review_items WHERE id=$1', [id]);
    if (!lookup.rows[0]) {await client.query('ROLLBACK'); return null;}
    const caseId = String(lookup.rows[0].case_id);
    const cases = await client.query('SELECT * FROM cases WHERE id=$1 FOR UPDATE', [caseId]);
    const items = await client.query('SELECT * FROM ai_review_items WHERE id=$1 FOR UPDATE', [id]);
    const row = items.rows[0];
    if (row.status !== 'pending') throw new ReviewConflictError('Review already resolved');
    if (row.context_active === false) throw new ReviewConflictError('The linked review context was revoked');
    const field = row.field as ThreadAwareField;
    const column = columns[field];
    if (!column || !cases.rows[0] || cases.rows[0].excluded_at) throw new ReviewConflictError('Review case or field unavailable');
    const currentValue = cases.rows[0][column] ?? null;
    if (canonicalReviewValue(currentValue) !== canonicalReviewValue(row.existing_value)) throw new ReviewConflictError('Case field changed since review was created; reload before deciding');
    let finalValue = action === 'keep' ? currentValue : action === 'apply' ? row.suggested_value : manualValue;
    if (field === 'deliverables') {
      const normalized = normalizeDeliverables(finalValue);
      if (finalValue !== null && normalized === null) throw new Error('Invalid deliverables review value');
      finalValue = normalized;
    } else if (field === 'missingFields') {
      if (!Array.isArray(finalValue) || !finalValue.every((value) => typeof value === 'string')) throw new Error('Invalid missing fields');
    } else if (field === 'quoteAmount') {
      if (finalValue !== null && (typeof finalValue !== 'number' || !Number.isSafeInteger(finalValue) || finalValue < 0)) throw new Error('Invalid quote amount');
    } else if (finalValue !== null && typeof finalValue !== 'string') throw new Error('Invalid review value');
    if (action !== 'keep' || field === 'deliverables') {
      const isJson = field === 'deliverables' || field === 'missingFields';
      await client.query(`UPDATE cases SET ${column}=$2${isJson ? '::jsonb' : ''}${field === 'deliverables' ? ", deliverables_source='user_confirmed'" : ''},updated_at=now() WHERE id=$1`, [caseId, isJson ? JSON.stringify(finalValue) : finalValue]);
    }
    const status = action === 'apply' ? 'applied' : action === 'keep' ? 'kept' : 'edited';
    const updated = await client.query('UPDATE ai_review_items SET status=$2,resolved_at=now() WHERE id=$1 RETURNING *', [id, status]);
    const history = await client.query(`INSERT INTO ai_review_history (id,review_item_id,message_id,case_id,field,action,previous_value,suggested_value,final_value,actor)
      VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9::jsonb,$10) RETURNING *`,
    [`review-history-${randomUUID()}`, id, row.message_id, caseId, field, action, JSON.stringify(currentValue), JSON.stringify(row.suggested_value), JSON.stringify(finalValue), actor]);
    await syncReviewState(client, caseId);
    await client.query('COMMIT');
    return {item: mapReviewItem(updated.rows[0]), history: mapHistory(history.rows[0])};
  } catch (error) {await client.query('ROLLBACK'); throw error;} finally {client.release();}
}
