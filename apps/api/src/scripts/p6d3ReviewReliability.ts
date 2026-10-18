import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import type {AiExtraction, ThreadFieldConflict} from '@casebee/shared';
import {pool} from '../db/pool.js';
import {createAiExtraction} from '../repositories/aiExtractionsRepository.js';
import {canonicalReviewValue, findReviewItemsByMessageId, reconcileReviewItems, resolveReviewItem, ReviewConflictError, reviewDedupKey} from '../repositories/aiReviewRepository.js';
import {findCaseById, updateCaseFields, updateCaseFromReanalysis, updateCaseFromThreadExtraction} from '../repositories/casesRepository.js';
import {importMessage} from '../services/messageImportService.js';
import {reanalyzeMessage} from '../services/messageReanalysisService.js';
import {findAllMessages} from '../repositories/messagesRepository.js';

const runId = `p6d3-${Date.now()}-${randomUUID()}`;
const id = (label: string) => `${runId}-${label}-${randomUUID()}`;
const results: {name: string; ok: boolean; error?: string}[] = [];

async function guard() {
  assert.equal(process.env.CASEBEE_TEST_MODE, 'true', 'Requires CASEBEE_TEST_MODE=true; no writes performed');
  const database = process.env.CASEBEE_TEST_DATABASE_ID;
  assert(database && /^casebee_p6d3_[a-zA-Z0-9_]+$/.test(database), 'Requires an isolated CASEBEE_TEST_DATABASE_ID beginning casebee_p6d3_');
  const url = new URL(process.env.DATABASE_URL ?? '');
  assert(['postgres:', 'postgresql:'].includes(url.protocol), 'Requires an explicit PostgreSQL DATABASE_URL');
  assert.equal(decodeURIComponent(url.pathname.slice(1)), database, 'DATABASE_URL must match the isolated database ID');
  assert.equal((await pool.query('SELECT current_database() AS name')).rows[0].name, database, 'Connected database must match before any writes');
  // Read-only preflight: the parent must migrate the isolated database, not this script.
  await pool.query('SELECT extraction_id, dedup_key FROM ai_review_items LIMIT 0');
  await pool.query('SELECT event_source, review_reason, review_item_ids FROM ai_extractions LIMIT 0');
  process.env.AI_PROVIDER = 'rule';
}

async function test(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    results.push({name, ok: true});
  } catch (error) {
    results.push({name, ok: false, error: error instanceof Error ? error.stack ?? error.message : String(error)});
  }
}

const extraction: AiExtraction = {
  clientName: 'P6D3', projectItem: 'Video', quoteAmount: 10000,
  expectedDeadline: null, submissionDeadline: null, publishDeadline: null,
  deliverables: null, deliverablesSource: null, nextAction: null, nextActionSource: null,
  requiredMaterials: [], providedMaterials: [], intent: 'Inquiry',
  caseStatus: '\u9700\u6c42\u78ba\u8a8d\u4e2d', missingFields: [], summary: 'P6D3 fixture', suggestedReply: '',
};

async function fixture() {
  const customerId = id('customer');
  const caseId = id('case');
  const messageId = id('message');
  await pool.query("INSERT INTO customers(id,name,platform,contact_handle) VALUES ($1,'P6D3','Gmail',$2)", [customerId, `${customerId}@example.test`]);
  await pool.query(`INSERT INTO cases(id,code,customer_id,customer_name,title,platform,status,project_item,quote_amount)
    VALUES ($1,$1,$2,'P6D3','P6D3','Gmail',$3,'Video',10000)`, [caseId, customerId, extraction.caseStatus]);
  await pool.query(`INSERT INTO messages(id,platform,sender_id,sender_name,text,timestamp,thread_id,case_id,raw_payload)
    VALUES ($1,'Gmail',$2,'P6D3','P6D3 controlled fixture',now(),$1,$3,$4::jsonb)`,
  [messageId, `${customerId}@example.test`, caseId, JSON.stringify({p6d3RunId: runId, gmailMessageId: messageId})]);
  return {caseId, messageId};
}

type Fixture = Awaited<ReturnType<typeof fixture>>;
const quoteConflict: ThreadFieldConflict = {field: 'quoteAmount', existing: 10000, extracted: 20000, reason: 'P6D3 controlled conflict'};

async function candidate(f: Fixture, conflicts: ThreadFieldConflict[] = [quoteConflict]) {
  const row = await createAiExtraction(f.messageId, extraction, 'p6d3-rule-fixture', {threadContext: {
    extraction, extractedFields: {}, inheritedFields: {}, changedFields: {}, clearedFields: {},
    conflictingFields: conflicts, fieldSources: {}, needsHumanReview: conflicts.length > 0,
    threadSummary: null, existingCaseId: f.caseId,
  }});
  return String(row.id);
}

async function reconcile(f: Fixture, extractionId: string, eventSource: 'import' | 'reanalysis' = 'import', conflicts = [quoteConflict]) {
  return reconcileReviewItems({...f, extractionId, eventSource, conflicts});
}

async function extractions(messageId: string) {
  return (await pool.query('SELECT * FROM ai_extractions WHERE message_id=$1 ORDER BY created_at,id', [messageId])).rows;
}

async function history(messageId: string) {
  return (await pool.query('SELECT * FROM ai_review_history WHERE message_id=$1 ORDER BY id', [messageId])).rows;
}

async function caseRow(caseId: string) {
  return (await pool.query('SELECT * FROM cases WHERE id=$1', [caseId])).rows[0];
}

async function assertState(f: Fixture, pending: boolean, status: 'pending' | 'resolved' | 'none', expectedIds?: string[]) {
  const items = await findReviewItemsByMessageId(f.messageId);
  const active = items.filter((item) => item.status === 'pending' && !item.isStale);
  assert.equal(active.length > 0, pending, 'Review item actionability agrees');
  const alerts = (await pool.query("SELECT * FROM alerts WHERE case_id=$1 AND type='needs_human_review' AND resolved_at IS NULL", [f.caseId])).rows;
  assert.equal(alerts.length, pending ? 1 : 0, 'Exactly one active review alert, or none');
  for (const item of active) assert.equal(item.alertId, alerts[0].id);
  const linked = (await extractions(f.messageId)).filter((row) => row.review_item_ids !== null);
  assert(linked.length > 0, 'At least one lifecycle-linked extraction');
  for (const row of linked) {
    assert.equal(row.needs_human_review, pending, 'Extraction review flag agrees');
    assert.equal(row.review_status, status, 'Extraction review status agrees');
    assert(['import', 'reanalysis'].includes(row.event_source));
    assert.equal(typeof row.review_reason, 'string');
    assert.deepEqual([...row.review_item_ids].sort(), [...(expectedIds ?? items.map((item) => item.id))].sort());
  }
}

async function gmail(threadId: string, text: string) {
  return importMessage({platform: 'Gmail', senderId: `${threadId}@example.test`, senderName: 'P6D3', threadId, text,
    timestamp: '2026-10-18T12:00:00.000Z', rawPayload: {p6d3RunId: runId, gmailMessageId: id('gmail'), threadId, subject: 'P6D3 video scope'}});
}

// Escaped fixture text keeps the script ASCII while exercising the real Chinese rule extractor.
const initialMail = '\u9700\u8981 3 \u652f\u54c1\u724c\u77ed\u5f71\u97f3\uff0c\u9810\u7b97 30000\u3002';
const changedMail = '\u6539\u6210 5 \u652f\u54c1\u724c\u77ed\u5f71\u97f3\u3002';

async function main() {
  await guard();

  await test('Canonical JSON and dedup identity preserve types, array order, and scope', async () => {
    assert.equal(canonicalReviewValue({b: [null, 2], a: true}), canonicalReviewValue({a: true, b: [null, 2]}));
    const values = [null, [], '', '1', 1, false, [1, 2], [2, 1]];
    assert.equal(new Set(values.map(canonicalReviewValue)).size, values.length);
    const key = reviewDedupKey('c', 'm', 'deliverables', {b: 2, a: 1});
    assert.equal(key, reviewDedupKey('c', 'm', 'deliverables', {a: 1, b: 2}));
    assert.notEqual(key, reviewDedupKey('other', 'm', 'deliverables', {a: 1, b: 2}));
    assert.notEqual(key, reviewDedupKey('c', 'other', 'deliverables', {a: 1, b: 2}));
    assert.notEqual(key, reviewDedupKey('c', 'm', 'missingFields', {a: 1, b: 2}));
    assert.equal(new Set(values.map((value) => reviewDedupKey('c', 'm', 'deliverables', value))).size, values.length);
  });

  for (const action of ['apply', 'keep'] as const) {
    await test(`Mock Gmail conflict, repeated reanalysis, ${action}, and no reopening`, async () => {
      const threadId = id(`gmail-${action}`);
      const initial = await gmail(threadId, initialMail);
      assert.equal(initial.case.deliverables?.[0].quantity, 3);
      const changed = await gmail(threadId, changedMail);
      assert.equal(changed.case.id, initial.case.id);
      const f = {caseId: changed.case.id, messageId: changed.message.id};
      const items = await findReviewItemsByMessageId(f.messageId);
      assert.equal(items.length, 1, 'Real new mail creates one scope review');
      const item = items[0];
      assert.equal(item.field, 'deliverables');
      assert.equal(item.status, 'pending');
      assert(item.extractionId && item.dedupKey);
      assert.equal(item.dedupKey, reviewDedupKey(f.caseId, f.messageId, item.field, item.suggestedValue));
      assert.deepEqual((await findCaseById(f.caseId))?.deliverables, initial.case.deliverables, 'Conflict does not overwrite case');
      assert(changed.alerts.some((alert) => alert.id === item.alertId && alert.type === 'needs_human_review'));
      assert.equal(changed.threadContext.needsHumanReview, true);
      assert.equal((await extractions(f.messageId))[0].review_reason, 'new_message_conflict');
      await assertState(f, true, 'pending', [item.id]);
      for (let i = 0; i < 2; i++) assert(await reanalyzeMessage(f.messageId));
      assert.deepEqual((await findReviewItemsByMessageId(f.messageId)).map((row) => row.id), [item.id]);
      assert.equal((await extractions(f.messageId)).length, 3);
      for (const row of (await extractions(f.messageId)).filter((row) => row.event_source === 'reanalysis')) {
        assert.equal(row.review_reason, 'existing_pending_review');
      }
      await assertState(f, true, 'pending', [item.id]);
      const decision = await resolveReviewItem(item.id, action);
      assert(decision);
      assert.equal(decision.item.status, action === 'apply' ? 'applied' : 'kept');
      const expected = action === 'apply' ? item.suggestedValue : item.existingValue;
      assert.deepEqual((await findCaseById(f.caseId))?.deliverables, expected);
      assert.equal((await findCaseById(f.caseId))?.deliverablesSource, 'user_confirmed');
      assert.deepEqual(decision.history.finalValue, expected);
      await assertState(f, false, 'resolved', [item.id]);
      for (let i = 0; i < 2; i++) assert(await reanalyzeMessage(f.messageId));
      assert.equal((await findReviewItemsByMessageId(f.messageId)).length, 1);
      assert.equal((await history(f.messageId)).length, 1);
      assert.deepEqual((await findCaseById(f.caseId))?.deliverables, expected);
      assert((await extractions(f.messageId)).some((row) => row.review_reason === 'existing_decision'));
      await assertState(f, false, 'resolved', [item.id]);
      const nextMail = await gmail(threadId, action === 'apply' ? initialMail : changedMail);
      const nextItems = await findReviewItemsByMessageId(nextMail.message.id);
      assert.equal(nextItems.length, 1, 'A new message can propose a change after a prior decision');
      assert.notEqual(nextItems[0].id, item.id);
      assert.equal(nextItems[0].status, 'pending');
      assert.deepEqual(nextMail.case.deliverables, expected, 'New request still cannot overwrite reviewed values');
    });
  }

  await test('User-confirmed old mail is historical, but new mail creates a conflict', async () => {
    const threadId = id('confirmed');
    const initial = await gmail(threadId, initialMail);
    const confirmed = [{name: '\u54c1\u724c\u77ed\u5f71\u97f3', quantity: 7, unit: '\u652f'}];
    assert(await updateCaseFields(initial.case.id, {deliverables: confirmed}));
    for (let i = 0; i < 2; i++) assert(await reanalyzeMessage(initial.message.id));
    const old = {caseId: initial.case.id, messageId: initial.message.id};
    assert.equal((await findReviewItemsByMessageId(old.messageId)).length, 0);
    assert.equal((await findAllMessages()).find((row) => row.id === old.messageId)?.needsHumanReview, false);
    const historical = (await extractions(old.messageId)).filter((row) => row.event_source === 'reanalysis');
    assert.equal(historical.length, 2);
    for (const row of historical) {
      assert.equal(row.review_reason, 'historical_difference');
      assert(row.conflicting_fields.some((conflict: ThreadFieldConflict) => conflict.field === 'deliverables'), 'Conflict evidence is retained');
    }
    await assertState(old, false, 'none', []);
    assert.deepEqual((await findCaseById(old.caseId))?.deliverables, confirmed);
    const changed = await gmail(threadId, changedMail);
    assert.equal(changed.case.id, old.caseId);
    const fresh = {caseId: old.caseId, messageId: changed.message.id};
    assert.equal((await findReviewItemsByMessageId(fresh.messageId)).length, 1);
    assert.deepEqual((await findCaseById(old.caseId))?.deliverables, confirmed);
    await assertState(fresh, true, 'pending');
  });

  for (const action of ['apply', 'keep', 'edit'] as const) {
    await test(`Decision ${action} writes exactly one history and synchronizes state`, async () => {
      const f = await fixture();
      const extractionId = await candidate(f);
      const review = await reconcile(f, extractionId);
      assert.equal(review.reason, 'new_message_conflict');
      assert.equal(review.needsHumanReview, true);
      assert.equal(review.items.length, 1);
      const item = review.items[0];
      await assertState(f, true, 'pending');
      const evidence = (await extractions(f.messageId))[0].conflicting_fields;
      const decision = await resolveReviewItem(item.id, action, action === 'edit' ? 25000 : undefined);
      assert(decision);
      const expected = action === 'apply' ? 20000 : action === 'keep' ? 10000 : 25000;
      assert.equal((await caseRow(f.caseId)).quote_amount, expected);
      assert.equal(decision.item.status, action === 'apply' ? 'applied' : action === 'keep' ? 'kept' : 'edited');
      assert(decision.item.resolvedAt);
      assert.equal(decision.history.action, action);
      assert.equal(decision.history.previousValue, 10000);
      assert.equal(decision.history.suggestedValue, 20000);
      assert.equal(decision.history.finalValue, expected);
      assert.equal((await history(f.messageId)).length, 1);
      assert.deepEqual((await extractions(f.messageId))[0].conflicting_fields, evidence);
      await assertState(f, false, 'resolved');
      const repeated = await reconcile(f, await candidate(f), 'reanalysis');
      assert.equal(repeated.reason, 'existing_decision');
      assert.equal(repeated.items[0].id, item.id);
      assert.equal(repeated.needsHumanReview, false);
      assert.deepEqual(repeated.alerts, []);
      await assert.rejects(() => resolveReviewItem(item.id, action, 25000), ReviewConflictError);
      assert.equal((await history(f.messageId)).length, 1);
      await assertState(f, false, 'resolved');
    });
  }

  await test('Stale apply/keep/edit reject without history or case changes', async () => {
    const f = await fixture();
    const review = await reconcile(f, await candidate(f));
    assert(await updateCaseFields(f.caseId, {quoteAmount: 15000}));
    const before = await caseRow(f.caseId);
    const beforeItems = (await pool.query('SELECT * FROM ai_review_items WHERE message_id=$1', [f.messageId])).rows;
    for (const action of ['apply', 'keep', 'edit'] as const) {
      await assert.rejects(() => resolveReviewItem(review.items[0].id, action, 25000), ReviewConflictError);
      assert.deepEqual(await caseRow(f.caseId), before);
      assert.deepEqual(await history(f.messageId), []);
      assert.deepEqual((await pool.query('SELECT * FROM ai_review_items WHERE message_id=$1', [f.messageId])).rows, beforeItems);
    }
    assert.equal((await findReviewItemsByMessageId(f.messageId))[0].isStale, true);
    const stale = await reconcile(f, await candidate(f), 'reanalysis');
    assert.equal(stale.reason, 'stale_review');
    assert.equal(stale.needsHumanReview, false);
    await assertState(f, false, 'none');
    assert.equal((await caseRow(f.caseId)).quote_amount, 15000);
  });

  for (const mode of ['same-extraction', 'multiple-extractions', 'legacy-null-key'] as const) {
    await test(`Concurrent reconciliation: ${mode}`, async () => {
      const f = await fixture();
      let legacyId: string | undefined;
      if (mode === 'legacy-null-key') {
        legacyId = id('legacy-review');
        await pool.query(`INSERT INTO ai_review_items(id,message_id,case_id,field,existing_value,suggested_value,source,is_conflict)
          VALUES ($1,$2,$3,'quoteAmount','10000'::jsonb,'20000'::jsonb,'conflict',true)`, [legacyId, f.messageId, f.caseId]);
      }
      const firstId = await candidate(f);
      const extractionIds = mode === 'same-extraction' ? Array<string>(8).fill(firstId)
        : [firstId, ...await Promise.all(Array.from({length: 7}, () => candidate(f)))];
      const settled = await Promise.allSettled(extractionIds.map((extractionId) => reconcile(f, extractionId)));
      for (const result of settled) {
        assert.equal(result.status, 'fulfilled', result.status === 'rejected' ? String(result.reason) : '');
      }
      const items = await findReviewItemsByMessageId(f.messageId);
      assert.equal(items.length, 1);
      const item = items[0];
      if (legacyId) {
        assert.equal(item.id, legacyId);
        assert.equal(item.dedupKey, null, 'Legacy key is not backfilled');
        assert.equal(item.extractionId, null, 'Legacy provenance is not backfilled');
      } else {
        assert.equal(item.dedupKey, reviewDedupKey(f.caseId, f.messageId, 'quoteAmount', 20000));
        assert(extractionIds.includes(item.extractionId!));
      }
      for (const result of settled) if (result.status === 'fulfilled') {
        assert.deepEqual(result.value.items.map((row) => row.id), [item.id]);
        assert.equal(result.value.needsHumanReview, true);
        assert.equal(result.value.alerts.length, 1);
        assert.equal(result.value.alerts[0].id, item.alertId);
      }
      assert.equal((await extractions(f.messageId)).length, new Set(extractionIds).size);
      await assertState(f, true, 'pending', [item.id]);
      assert.equal((await caseRow(f.caseId)).quote_amount, 10000);
      assert.deepEqual(await history(f.messageId), []);
      assert(await resolveReviewItem(item.id, 'keep'));
      await assertState(f, false, 'resolved', [item.id]);
    });
  }

  await test('Parallel decisions have one winner and one history', async () => {
    const f = await fixture();
    const review = await reconcile(f, await candidate(f));
    await reconcile(f, await candidate(f), 'reanalysis');
    const settled = await Promise.allSettled([
      resolveReviewItem(review.items[0].id, 'apply'),
      resolveReviewItem(review.items[0].id, 'keep'),
      resolveReviewItem(review.items[0].id, 'edit', 25000),
    ]);
    const winners = settled.filter((result) => result.status === 'fulfilled');
    assert.equal(winners.length, 1);
    assert(winners[0].status === 'fulfilled' && winners[0].value);
    for (const result of settled) if (result.status === 'rejected') assert(result.reason instanceof ReviewConflictError);
    const rows = await history(f.messageId);
    assert.equal(rows.length, 1);
    assert.equal((await caseRow(f.caseId)).quote_amount, rows[0].final_value);
    assert.equal(winners[0].value.history.id, rows[0].id);
    await assertState(f, false, 'resolved');
  });

  await test('Legacy multiple review alerts consolidate without leaving orphan alerts', async () => {
    const f = await fixture();
    const unrelated = id('unrelated-alert');
    await pool.query("INSERT INTO alerts(id,case_id,type,title,message,severity) VALUES ($1,$2,'needs_human_review','Unrelated','Leave unchanged','warning')", [unrelated, f.caseId]);
    const legacyIds = [id('legacy-alert-one'), id('legacy-alert-two')];
    for (const alertId of legacyIds) await pool.query("INSERT INTO alerts(id,case_id,type,title,message,severity) VALUES ($1,$2,'needs_human_review','Legacy','Review','warning')", [alertId, f.caseId]);
    for (const [index, field, baseline, suggested] of [[0, 'quoteAmount', 10000, 20000], [1, 'projectItem', 'Video', 'Website']] as const) {
      await pool.query(`INSERT INTO ai_review_items(id,message_id,case_id,alert_id,field,existing_value,suggested_value,source,is_conflict)
        VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,'conflict',true)`, [id('legacy-item'), f.messageId, f.caseId, legacyIds[index], field, JSON.stringify(baseline), JSON.stringify(suggested)]);
    }
    const review = await reconcile(f, await candidate(f));
    assert.equal(review.items.length, 2);
    assert.equal(new Set(review.items.map((item) => item.alertId)).size, 1);
    for (const item of review.items) await resolveReviewItem(item.id, 'keep');
    assert((await pool.query('SELECT resolved_at FROM alerts WHERE id=ANY($1::text[])', [legacyIds])).rows.every((row) => row.resolved_at));
    assert.equal((await pool.query('SELECT resolved_at FROM alerts WHERE id=$1', [unrelated])).rows[0].resolved_at, null);
  });

  await test('Analysis snapshots cannot undo a committed human decision', async () => {
    const f = await fixture();
    const review = await reconcile(f, await candidate(f));
    const snapshot = await findCaseById(f.caseId);
    assert(snapshot);
    await resolveReviewItem(review.items[0].id, 'edit', 25000);
    await assert.rejects(() => updateCaseFromReanalysis(f.caseId, extraction, snapshot), ReviewConflictError);
    await assert.rejects(() => updateCaseFromThreadExtraction(f.caseId, extraction, snapshot), ReviewConflictError);
    assert.equal((await caseRow(f.caseId)).quote_amount, 25000);
    assert.equal((await history(f.messageId)).length, 1);
  });

  await test('Explicit reviewed null is not filled back by reanalysis', async () => {
    const threadId = id('null-quote');
    await gmail(threadId, initialMail);
    const changed = await gmail(threadId, '\u9810\u7b97\u6539\u6210 50000\u3002');
    const review = (await findReviewItemsByMessageId(changed.message.id)).find((row) => row.field === 'quoteAmount');
    assert(review);
    await resolveReviewItem(review.id, 'edit', null);
    await reanalyzeMessage(changed.message.id);
    assert.equal((await findCaseById(changed.case.id))?.quoteAmount, null);
    assert.equal((await findReviewItemsByMessageId(changed.message.id)).length, 1);
  });

  await test('Reactivated pending review has a linked open alert that closes after decision', async () => {
    const f = await fixture();
    const review = await reconcile(f, await candidate(f));
    await updateCaseFields(f.caseId, {quoteAmount: 15000});
    assert.equal((await findAllMessages()).find((row) => row.id === f.messageId)?.reviewStatus, 'none');
    await updateCaseFields(f.caseId, {quoteAmount: 10000});
    await assertState(f, true, 'pending');
    await reconcile(f, await candidate(f), 'reanalysis');
    await resolveReviewItem(review.items[0].id, 'keep');
    await assertState(f, false, 'resolved');
  });

  await test('HTTP stale decision returns 409 and message UI has no actionable badge', async () => {
    const f = await fixture();
    const review = await reconcile(f, await candidate(f));
    await updateCaseFields(f.caseId, {quoteAmount: 15000});
    assert.equal((await findAllMessages()).find((row) => row.id === f.messageId)?.needsHumanReview, false);
    const port = 43000 + Math.floor(Math.random() * 1000);
    const base = `http://127.0.0.1:${port}`;
    let occupied = false;
    try {await fetch(`${base}/api/health`); occupied = true;} catch {}
    assert(!occupied, 'Refuse an occupied test port');
    const server = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
      cwd: fileURLToPath(new URL('../..', import.meta.url)),
      env: {...process.env, API_PORT: String(port), GMAIL_AUTO_POLL_ENABLED: 'false', AI_PROVIDER: 'rule'}, stdio: 'ignore',
    });
    try {
      let ready = false;
      for (let i = 0; i < 60; i++) {
        try {ready = (await fetch(`${base}/api/health`)).ok;} catch {}
        if (ready) break;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      assert(ready, 'Isolated API must start');
      const response = await fetch(`${base}/api/reviews/${review.items[0].id}/resolve`, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({action: 'apply'})});
      assert.equal(response.status, 409);
      assert.equal((await history(f.messageId)).length, 0);
      await assertState(f, false, 'none');
    } finally {
      server.kill('SIGTERM');
      await new Promise<void>((resolve) => {if (server.exitCode !== null || server.signalCode !== null) resolve(); else server.once('exit', () => resolve());});
    }
  });

  await test('Unlinked legacy extraction, review, and history are not backfilled or rewritten', async () => {
    const f = await fixture();
    const legacyExtraction = id('legacy-extraction');
    const legacyReview = id('legacy-kept');
    await pool.query(`INSERT INTO ai_extractions(id,message_id,intent,case_status,needs_human_review,review_status,conflicting_fields)
      VALUES ($1,$2,'Legacy',$3,true,'pending',$4::jsonb)`, [legacyExtraction, f.messageId, extraction.caseStatus, JSON.stringify([quoteConflict])]);
    await pool.query(`INSERT INTO ai_review_items(id,message_id,case_id,field,existing_value,suggested_value,source,status,resolved_at)
      VALUES ($1,$2,$3,'quoteAmount','10000'::jsonb,'20000'::jsonb,'conflict','kept',now())`, [legacyReview, f.messageId, f.caseId]);
    await pool.query(`INSERT INTO ai_review_history(id,review_item_id,message_id,case_id,field,action,previous_value,suggested_value,final_value)
      VALUES ($1,$2,$3,$4,'quoteAmount','keep','10000'::jsonb,'20000'::jsonb,'10000'::jsonb)`, [id('legacy-history'), legacyReview, f.messageId, f.caseId]);
    const beforeExtraction = (await extractions(f.messageId))[0];
    const beforeReview = (await pool.query('SELECT * FROM ai_review_items WHERE id=$1', [legacyReview])).rows[0];
    const beforeHistory = await history(f.messageId);
    const beforeCase = await caseRow(f.caseId);
    const review = await reconcile(f, await candidate(f));
    assert.equal(review.reason, 'existing_decision');
    assert.equal(review.needsHumanReview, false);
    assert.deepEqual(review.items.map((item) => item.id), [legacyReview]);
    assert.deepEqual((await extractions(f.messageId)).find((row) => row.id === legacyExtraction), beforeExtraction);
    assert.equal(beforeExtraction.event_source, null);
    assert.equal(beforeExtraction.review_reason, null);
    assert.equal(beforeExtraction.review_item_ids, null);
    assert.deepEqual((await pool.query('SELECT * FROM ai_review_items WHERE id=$1', [legacyReview])).rows[0], beforeReview);
    assert.deepEqual(await history(f.messageId), beforeHistory);
    assert.deepEqual(await caseRow(f.caseId), beforeCase);
    await assertState(f, false, 'resolved', [legacyReview]);
  });

  console.log(JSON.stringify({ok: results.every((result) => result.ok), runId, results}, null, 2));
  if (results.some((result) => !result.ok)) process.exitCode = 1;
}

// No migration or cleanup writes: the parent owns and drops the entire isolated DB.
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => pool.end());
