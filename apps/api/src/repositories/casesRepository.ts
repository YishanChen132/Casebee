import {randomUUID} from 'node:crypto';
import {normalizeDeliverables, normalizeMissingFields} from '@casebee/shared';
import type {AiExtraction, Alert, CaseDetail, CaseRecord, Customer, Platform} from '@casebee/shared';
import {pool} from '../db/pool.js';
import {findLatestBusinessProfileByCustomerId, findLatestBusinessRiskScoreByCustomerId} from './businessRepository.js';
import {findSimilarCases} from '../services/ragService.js';
import {computeStageAwareMissingFields, extractionFromCase as stageExtractionFromCase} from '../services/missingFieldService.js';
import {isMeaningfulDisplayText, sanitizeDisplayText} from '../services/emailBodyNormalizer.js';
import {syncMissingFieldAlerts} from './alertsRepository.js';
import {mapAlert, mapCase, mapMessage} from './mappers.js';
import {refreshCaseReviewState, ReviewConflictError} from './aiReviewRepository.js';

const validCaseStatuses: CaseRecord['status'][] = [
  '潛在詢問',
  '需求確認中',
  '已報價',
  '等待回覆',
  '已確認合作',
  '進行中',
  '等待素材',
  '待修改',
  '待交付',
  '已完成',
  '已流失',
];

function mapAiExtraction(row: Record<string, unknown>): AiExtraction {
  return {
    clientName: row.client_name ? String(row.client_name) : null,
    projectItem: row.project_item ? String(row.project_item) : null,
    quoteAmount: row.quote_amount === null ? null : Number(row.quote_amount),
    expectedDeadline: row.expected_deadline ? String(row.expected_deadline) : null,
    submissionDeadline: row.submission_deadline ? String(row.submission_deadline) : null,
    publishDeadline: row.publish_deadline ? String(row.publish_deadline) : null,
    deliverables: normalizeDeliverables(row.deliverables),
    deliverablesSource: row.deliverables_source ? row.deliverables_source as AiExtraction['deliverablesSource'] : null,
    nextAction: row.next_action ? String(row.next_action) : null,
    nextActionSource: row.next_action_source ? row.next_action_source as AiExtraction['nextActionSource'] : null,
    requiredMaterials: Array.isArray(row.required_materials) ? row.required_materials.map(String) : [],
    providedMaterials: Array.isArray(row.provided_materials) ? row.provided_materials.map(String) : [],
    intent: String(row.intent),
    caseStatus: row.case_status as AiExtraction['caseStatus'],
    missingFields: normalizeMissingFields(Array.isArray(row.missing_fields) ? row.missing_fields.map(String) : []),
    summary: String(row.summary),
    suggestedReply: String(row.suggested_reply),
  };
}

function extractionFromCase(item: CaseRecord): AiExtraction {
  return {
    clientName: item.customerName,
    projectItem: item.projectItem,
    quoteAmount: item.quoteAmount,
    expectedDeadline: item.expectedDeadline,
    submissionDeadline: item.submissionDeadline,
    publishDeadline: item.publishDeadline,
    deliverables: item.deliverables,
    deliverablesSource: item.deliverablesSource,
    nextAction: item.nextAction,
    nextActionSource: item.nextActionSource,
    requiredMaterials: item.requiredMaterials,
    providedMaterials: item.providedMaterials,
    intent: item.summary,
    caseStatus: item.status,
    missingFields: item.missingFields,
    summary: item.summary,
    suggestedReply: '',
  };
}

export async function findAllCases(): Promise<CaseRecord[]> {
  const result = await pool.query('SELECT * FROM cases WHERE excluded_at IS NULL ORDER BY updated_at DESC');
  return result.rows.map(mapCase);
}

export async function findCaseById(id: string): Promise<CaseRecord | null> {
  const result = await pool.query('SELECT *, md5(to_jsonb(cases)::text) AS analysis_token FROM cases WHERE id = $1 AND excluded_at IS NULL', [id]);
  if (!result.rows[0]) return null;
  // Internal optimistic token, not part of API JSON or the public Case contract.
  return Object.defineProperty(mapCase(result.rows[0]), 'analysisToken', {value: result.rows[0].analysis_token});
}

export async function findCaseByIdIncludingExcluded(id: string): Promise<CaseRecord | null> {
  const result = await pool.query('SELECT * FROM cases WHERE id = $1', [id]);
  return result.rows[0] ? mapCase(result.rows[0]) : null;
}

export async function findCaseDetailById(id: string, options: {includeExcluded?: boolean} = {}): Promise<CaseDetail | null> {
  const item = options.includeExcluded ? await findCaseByIdIncludingExcluded(id) : await findCaseById(id);
  if (!item) {
    return null;
  }

  const messageVisibilityClause = options.includeExcluded ? '' : 'AND excluded_at IS NULL';
  const extractionVisibilityClause = options.includeExcluded ? '' : 'AND messages.excluded_at IS NULL';

  const [messagesResult, alertsResult, aiExtractionsResult, businessProfile, businessRiskScore] = await Promise.all([
    pool.query(`SELECT * FROM messages WHERE case_id = $1 ${messageVisibilityClause} ORDER BY timestamp DESC, created_at DESC`, [id]),
    pool.query('SELECT * FROM alerts WHERE case_id = $1 ORDER BY created_at DESC', [id]),
    pool.query(
      `SELECT ai_extractions.*
       FROM ai_extractions
       INNER JOIN messages ON messages.id = ai_extractions.message_id
        WHERE messages.case_id = $1 ${extractionVisibilityClause}
          AND to_jsonb(ai_extractions)->>'case_message_link_id' IS NULL
       ORDER BY ai_extractions.created_at DESC`,
      [id],
    ),
    findLatestBusinessProfileByCustomerId(item.customerId),
    findLatestBusinessRiskScoreByCustomerId(item.customerId),
  ]);
  const aiExtractions = aiExtractionsResult.rows.map(mapAiExtraction);
  const similarCases = await findSimilarCases(aiExtractions[0] ?? extractionFromCase(item));

  return {
    case: item,
    messages: messagesResult.rows.map(mapMessage),
    alerts: alertsResult.rows.map((row) => mapAlert(row) as Alert),
    aiExtractions,
    businessProfile,
    businessRiskScore,
    similarCases,
  };
}

export async function markCaseAsNonCase(caseId: string, reason: string) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const current = await client.query('SELECT * FROM cases WHERE id = $1 FOR UPDATE', [caseId]);
    const row = current.rows[0];
    if (!row) {
      await client.query('ROLLBACK');
      return null;
    }
    if (row.excluded_at && row.exclusion_source !== 'manual_non_case') {
      throw new Error('Case is already hidden by another source and was not changed.');
    }

    await client.query(
      `UPDATE messages
       SET excluded_at = COALESCE(excluded_at, now()),
           excluded_reason = CASE WHEN excluded_at IS NULL OR exclusion_source = 'manual_non_case' THEN $2 ELSE excluded_reason END,
           exclusion_source = CASE WHEN excluded_at IS NULL OR exclusion_source = 'manual_non_case' THEN 'manual_non_case' ELSE exclusion_source END
       WHERE case_id = $1`,
      [caseId, reason],
    );

    const caseResult = await client.query(
      `UPDATE cases
       SET excluded_at = COALESCE(excluded_at, now()),
           excluded_reason = $2,
           exclusion_source = 'manual_non_case',
           updated_at = now()
       WHERE id = $1
       RETURNING *`,
      [caseId, reason],
    );
    await client.query('COMMIT');
    return mapCase(caseResult.rows[0]);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function restoreNonCaseCase(caseId: string) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const current = await client.query('SELECT * FROM cases WHERE id = $1 FOR UPDATE', [caseId]);
    const row = current.rows[0];
    if (!row) {
      await client.query('ROLLBACK');
      return null;
    }
    if (!row.excluded_at) {
      await client.query('COMMIT');
      return mapCase(row);
    }
    if (row.exclusion_source !== 'manual_non_case') {
      throw new Error('Case is hidden by another source and was not restored.');
    }

    await client.query(
      `UPDATE messages
       SET excluded_at = NULL,
           excluded_reason = NULL,
           exclusion_source = NULL
       WHERE case_id = $1
         AND exclusion_source = 'manual_non_case'`,
      [caseId],
    );

    const caseResult = await client.query(
      `UPDATE cases
       SET excluded_at = NULL,
           excluded_reason = NULL,
           exclusion_source = NULL,
           updated_at = now()
       WHERE id = $1
       RETURNING *`,
      [caseId],
    );
    await client.query('COMMIT');
    return mapCase(caseResult.rows[0]);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function createCaseFromExtraction(input: {customer: Customer; platform: Platform; extraction: AiExtraction}): Promise<CaseRecord> {
  const uuid = randomUUID();
  const id = `case-${uuid}`;
  const code = `#CB-${uuid.replaceAll('-', '').slice(0, 12).toUpperCase()}`;
  const projectItem = input.extraction.projectItem ?? '待釐清需求';
  const title = isMeaningfulDisplayText(input.customer.name) ? sanitizeDisplayText(input.customer.name) : sanitizeDisplayText(input.extraction.clientName) || '未命名案件';
  const customerName = isMeaningfulDisplayText(input.customer.name) ? sanitizeDisplayText(input.customer.name) : title;
  const riskLevel = input.extraction.missingFields.length > 0 ? 'warning' : 'normal';

  const result = await pool.query(
    `INSERT INTO cases (id, code, customer_id, customer_name, title, platform, status, project_item, quote_amount, expected_deadline, submission_deadline, publish_deadline, deliverables, deliverables_source, next_action, next_action_source, required_materials, provided_materials, summary, risk_level, missing_fields)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb, $14, $15, $16, $17::jsonb, $18::jsonb, $19, $20, $21::jsonb)
      RETURNING *`,
    [
      id,
      code,
      input.customer.id,
      customerName,
      title,
      input.platform,
      input.extraction.caseStatus,
      projectItem,
      input.extraction.quoteAmount,
      input.extraction.expectedDeadline,
      input.extraction.submissionDeadline,
      input.extraction.publishDeadline,
      input.extraction.deliverables === null ? null : JSON.stringify(normalizeDeliverables(input.extraction.deliverables)),
      input.extraction.deliverablesSource,
      input.extraction.nextAction,
      input.extraction.nextActionSource,
      JSON.stringify(input.extraction.requiredMaterials),
      JSON.stringify(input.extraction.providedMaterials),
      input.extraction.summary,
      riskLevel,
      JSON.stringify(normalizeMissingFields(input.extraction.missingFields)),
    ],
  );

  return mapCase(result.rows[0]);
}

export async function updateCaseRisk(caseId: string, riskLevel: CaseRecord['riskLevel']) {
  const result = await pool.query('UPDATE cases SET risk_level = $2, updated_at = now() WHERE id = $1 RETURNING *', [caseId, riskLevel]);
  return result.rows[0] ? mapCase(result.rows[0]) : null;
}

export async function updateCaseStatus(caseId: string, status: CaseRecord['status']) {
  if (!validCaseStatuses.includes(status)) {
    throw new Error('Invalid case status');
  }

  const result = await pool.query('UPDATE cases SET status = $2, next_action = CASE WHEN $2 IN (\'已完成\', \'已流失\') THEN NULL ELSE next_action END, next_action_source = CASE WHEN $2 IN (\'已完成\', \'已流失\') THEN NULL ELSE next_action_source END, updated_at = now() WHERE id = $1 RETURNING *', [caseId, status]);
  return result.rows[0] ? syncCaseMissingFields(mapCase(result.rows[0])) : null;
}

async function syncCaseMissingFields(caseRecord: CaseRecord) {
  const missingFields = computeStageAwareMissingFields({extraction: stageExtractionFromCase(caseRecord), caseRecord});
  await syncMissingFieldAlerts(caseRecord.id, missingFields);
  return updateCaseMissingFields(caseRecord.id, missingFields);
}

export async function updateCaseFields(caseId: string, input: {status?: CaseRecord['status']; quoteAmount?: number | null; expectedDeadline?: string | null; deliverables?: CaseRecord['deliverables']; summary?: string}) {
  if (input.status && !validCaseStatuses.includes(input.status)) {
    throw new Error('Invalid case status');
  }

  const updates: string[] = [];
  const values: unknown[] = [caseId];

  const addUpdate = (column: string, value: unknown) => {
    values.push(value);
    updates.push(`${column} = $${values.length}`);
  };

  if (input.status !== undefined) {
    addUpdate('status', input.status);
    if (input.status === '已完成' || input.status === '已流失') {
      addUpdate('next_action', null);
      addUpdate('next_action_source', null);
    }
  }
  if (input.quoteAmount !== undefined) {
    addUpdate('quote_amount', input.quoteAmount);
  }
  if (input.expectedDeadline !== undefined) {
    addUpdate('expected_deadline', input.expectedDeadline);
  }
  if (input.deliverables !== undefined) {
    addUpdate('deliverables', input.deliverables === null ? null : JSON.stringify(normalizeDeliverables(input.deliverables)));
    addUpdate('deliverables_source', 'user_confirmed');
  }
  if (input.summary !== undefined) {
    addUpdate('summary', input.summary);
  }

  if (updates.length === 0) {
    const existing = await findCaseById(caseId);
    return existing ? syncCaseMissingFields(existing) : null;
  }

  const result = await pool.query(`UPDATE cases SET ${updates.join(', ')}, updated_at = now() WHERE id = $1 RETURNING *`, values);
  if (result.rows[0]) await refreshCaseReviewState(caseId);
  return result.rows[0] ? syncCaseMissingFields(mapCase(result.rows[0])) : null;
}

export async function updateCaseMissingFields(caseId: string, missingFields: string[]): Promise<CaseRecord | null> {
  const riskLevel = missingFields.length > 0 ? 'warning' : 'normal';
  const result = await pool.query(
    `UPDATE cases
     SET missing_fields = $2::jsonb,
         risk_level = CASE WHEN risk_level = 'danger' THEN risk_level ELSE $3 END,
         updated_at = now()
     WHERE id = $1 AND excluded_at IS NULL
     RETURNING *`,
    [caseId, JSON.stringify(normalizeMissingFields(missingFields)), riskLevel],
  );
  return result.rows[0] ? mapCase(result.rows[0]) : null;
}

export async function updateCaseFromThreadExtraction(caseId: string, extraction: AiExtraction, baseline?: CaseRecord): Promise<CaseRecord | null> {
  const projectItem = extraction.projectItem ?? '待釐清需求';
  const riskLevel = extraction.missingFields.length > 0 ? 'warning' : 'normal';
  const result = await pool.query(
    `UPDATE cases
     SET project_item = $2,
          quote_amount = $3,
          expected_deadline = $4,
          submission_deadline = $5,
          publish_deadline = $6,
          deliverables = CASE WHEN deliverables_source = 'user_confirmed' THEN deliverables ELSE $7::jsonb END,
          deliverables_source = CASE WHEN deliverables_source = 'user_confirmed' THEN deliverables_source ELSE $8 END,
          next_action = $9,
          next_action_source = $10,
          required_materials = $11::jsonb,
          provided_materials = $12::jsonb,
          summary = $13,
          risk_level = $14,
          missing_fields = $15::jsonb,
          status = $16,
          updated_at = now()
      WHERE id = $1 AND excluded_at IS NULL AND ($17::text IS NULL OR md5(to_jsonb(cases)::text)=$17)
      RETURNING *`,
    [caseId, projectItem, extraction.quoteAmount, extraction.expectedDeadline, extraction.submissionDeadline, extraction.publishDeadline, extraction.deliverables === null ? null : JSON.stringify(normalizeDeliverables(extraction.deliverables)), extraction.deliverablesSource, extraction.nextAction, extraction.nextActionSource, JSON.stringify(extraction.requiredMaterials), JSON.stringify(extraction.providedMaterials), extraction.summary, riskLevel, JSON.stringify(normalizeMissingFields(extraction.missingFields)), extraction.caseStatus, (baseline as CaseRecord & {analysisToken?: string})?.analysisToken ?? null],
  );
  if (baseline && !result.rows[0]) throw new ReviewConflictError('Case changed during analysis; retry with current values');
  return result.rows[0] ? mapCase(result.rows[0]) : null;
}

export async function updateCaseFromReanalysis(caseId: string, extraction: AiExtraction, baseline?: CaseRecord | null) {
  const existing = baseline ?? await findCaseById(caseId);
  const submissionDeadline = existing?.submissionDeadline && extraction.submissionDeadline !== existing.submissionDeadline ? existing.submissionDeadline : extraction.submissionDeadline;
  const publishDeadline = existing?.publishDeadline && extraction.publishDeadline !== existing.publishDeadline ? existing.publishDeadline : extraction.publishDeadline;
  const expectedDeadline = existing?.expectedDeadline && extraction.expectedDeadline !== existing.expectedDeadline ? existing.expectedDeadline : extraction.expectedDeadline;
  const deliverables = existing?.deliverablesSource === 'user_confirmed' ? existing.deliverables : extraction.deliverables;
  const deliverablesSource = existing?.deliverablesSource === 'user_confirmed' ? existing.deliverablesSource : extraction.deliverablesSource;
  const projectItem = extraction.projectItem ?? '待釐清需求';
  const riskLevel = extraction.missingFields.length > 0 ? 'warning' : 'normal';
  const result = await pool.query(
    `UPDATE cases
     SET title = customer_name,
         project_item = $2,
          quote_amount = $3,
          expected_deadline = $4,
          submission_deadline = $5,
          publish_deadline = $6,
          deliverables = CASE WHEN deliverables_source = 'user_confirmed' THEN deliverables ELSE $7::jsonb END,
          deliverables_source = CASE WHEN deliverables_source = 'user_confirmed' THEN deliverables_source ELSE $8 END,
          next_action = $9,
          next_action_source = $10,
          required_materials = $11::jsonb,
          provided_materials = $12::jsonb,
          summary = $13,
          risk_level = $14,
          missing_fields = $15::jsonb,
          status = $16,
          updated_at = now()
     WHERE id = $1 AND excluded_at IS NULL AND ($17::text IS NULL OR md5(to_jsonb(cases)::text)=$17)
     RETURNING *`,
    [caseId, projectItem, extraction.quoteAmount, expectedDeadline, submissionDeadline, publishDeadline, deliverables === null ? null : JSON.stringify(normalizeDeliverables(deliverables)), deliverablesSource, extraction.nextAction, extraction.nextActionSource, JSON.stringify(extraction.requiredMaterials), JSON.stringify(extraction.providedMaterials), extraction.summary, riskLevel, JSON.stringify(normalizeMissingFields(extraction.missingFields)), extraction.caseStatus, (existing as CaseRecord & {analysisToken?: string})?.analysisToken ?? null],
  );
  if (existing && !result.rows[0]) throw new ReviewConflictError('Case changed during analysis; retry with current values');
  return result.rows[0] ? mapCase(result.rows[0]) : null;
}
