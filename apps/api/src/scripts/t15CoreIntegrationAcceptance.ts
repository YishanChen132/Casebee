import assert from 'node:assert/strict';
import {createHmac, randomUUID} from 'node:crypto';
import {readFile, readdir} from 'node:fs/promises';
import pg from 'pg';
import dotenv from 'dotenv';
import type {LinkingOperator} from '../services/linkingAuthorization.js';

// T15 owns its database and never imports application modules before the test environment is fixed.
dotenv.config = () => ({parsed: {}});
const prefix = 'casebee_t15_test_';
const id = (label: string) => `${label}-${randomUUID().replaceAll('-', '')}`;
const adminUrl = new URL(process.env.DATABASE_URL ?? 'postgresql://casebee:casebee@localhost:5432/casebee');
adminUrl.pathname = '/postgres';
adminUrl.search = '';
const admin = new pg.Client({connectionString: adminUrl.toString()});
const created: string[] = [];
const clients: pg.Client[] = [];
let backendPool: pg.Pool | undefined;
let passed = 0;
let failed = 0;
const names: string[] = [];
const migrations = new URL('../../../../database/migrations/', import.meta.url);

function checkDatabaseName(name: string) { assert.match(name, /^casebee_t15_test_[a-z0-9]+$/); }
async function test(name: string, work: () => Promise<void>) {
  try { await work(); passed++; names.push(name); console.log(`PASS ${name}`); }
  catch (error) { failed++; console.error(`FAIL ${name}: ${error instanceof Error ? error.message : 'assertion failed'}`); }
}
async function rows(table: string, where = '', values: unknown[] = []) {
  return (await backendPool!.query(`SELECT * FROM ${table} ${where}`, values)).rows;
}
async function snapshot(tables: string[]) {
  return Object.fromEntries(await Promise.all(tables.map(async table => [table, await rows(table, 'ORDER BY id')])));
}
async function createDatabase() {
  const name = `${prefix}${randomUUID().replaceAll('-', '')}`;
  checkDatabaseName(name);
  await admin.query(`CREATE DATABASE "${name}"`);
  created.push(name);
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  const client = new pg.Client({connectionString: url.toString()});
  clients.push(client);
  await client.connect();
  const files = (await readdir(migrations)).filter(file => /^00[1-7]_.*\.sql$/.test(file)).sort();
  assert.equal(files.length, 7);
  for (const file of files) {
    await client.query('BEGIN');
    try { await client.query(await readFile(new URL(file, migrations), 'utf8')); await client.query('COMMIT'); }
    catch (error) { await client.query('ROLLBACK'); throw error; }
  }
  assert.equal((await client.query('SELECT current_database() AS name')).rows[0].name, name);
  return {name, url: url.toString(), client};
}

const tables = ['customers', 'cases', 'messages', 'ai_extractions', 'ai_review_items', 'ai_review_history', 'alerts', 'platform_connections', 'line_webhook_events', 'case_message_links', 'cross_platform_link_history'];

try {
  await admin.connect();
  const fresh = await createDatabase();
  const environment: NodeJS.ProcessEnv = {
    NODE_ENV: 'test', CASEBEE_TEST_MODE: 'true', DATABASE_URL: fresh.url,
    AI_PROVIDER: 'rule', GMAIL_AUTO_POLL_ENABLED: 'false', LINE_WORKER_ENABLED: 'false',
    LINE_CHANNEL_ID: `t15-channel-${randomUUID().replaceAll('-', '')}`,
    LINE_CHANNEL_SECRET: `t15-secret-${randomUUID().replaceAll('-', '')}`, LINE_CHANNEL_ACCESS_TOKEN: '',
    GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '', GOOGLE_REDIRECT_URI: '', OPENAI_API_KEY: '', GEMINI_API_KEY: '',
    CROSS_PLATFORM_LINK_OPERATORS: '', BUSINESS_REGISTRY_PROVIDER: 'mock',
  };
  for (const key of ['PATH', 'Path', 'HOME', 'USERPROFILE', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR']) if (process.env[key]) environment[key] = process.env[key];
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, environment);
  const db = (await import('../db/pool.js')).pool;
  backendPool = db;
  assert.equal((await db.query('SELECT current_database() AS name')).rows[0].name, fresh.name);
  for (const table of tables) assert.equal((await db.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n, 0);

  const {importMessage} = await import('../services/messageImportService.js');
  const cases = await import('../repositories/casesRepository.js');
  const customers = await import('../repositories/customersRepository.js');
  const links = await import('../repositories/crossPlatformLinksRepository.js');
  const linking = await import('../services/crossPlatformLinkingService.js');
  const reviews = await import('../repositories/aiReviewRepository.js');
  const line = await import('../services/lineService.js');
  const gmail = await import('../services/gmailService.js');
  const {classifyPreparedMessage} = await import('../services/messageClassifier.js');
  const {preprocessEmail} = await import('../services/emailPreprocessor.js');

  const company = 'T15 Synthetic Company';
  const businessText = `${company} 詢問品牌短影音合作，預算 30000，交付 3 支影片，請於 2026-12-20 前報價。`;
  const gmailId = id('gmail-message');
  const gmailResult = await importMessage({platform: 'Gmail', senderId: 't15-gmail@example.invalid', senderName: company, threadId: id('gmail-thread'), text: businessText, rawPayload: {gmailMessageId: gmailId, synthetic: true}});
  let gmailCase = gmailResult.case;
  assert(gmailCase);

  await test('A Gmail business import creates scoped customer/thread/case/extraction', async () => {
    assert.equal((await rows('messages', 'WHERE id=$1', [gmailResult.message.id]))[0].raw_payload.gmailMessageId, gmailId);
    assert.equal(gmailResult.extraction.clientName, company);
    assert.equal(gmailResult.extraction.quoteAmount, 30000);
    assert.equal(gmailResult.extraction.projectItem, '短影音');
    assert.equal(gmailCase.customerName, company);
    assert.equal(gmailResult.message.platform, 'Gmail');
    assert.equal((await rows('ai_extractions', 'WHERE message_id=$1', [gmailResult.message.id])).length, 1);
  });

  const beforeNonbusiness = await snapshot(['customers', 'cases', 'messages', 'ai_extractions', 'alerts']);
  const nonbusinessText = 'Your verification code is 847201. Do not share this security code.';
  const nonbusinessClassification = gmail.classifySkippedGmailRecovery(nonbusinessText, false);
  await test('B Gmail nonbusiness triage does not create case, extraction, alert, reply, or contamination', async () => {
    assert.equal(nonbusinessClassification.classificationBucket, 'NON_CASE');
    assert.equal(nonbusinessClassification.shouldImportAsCase, false);
    assert.equal(classifyPreparedMessage(preprocessEmail(nonbusinessText)).type, 'system_notification');
    assert.deepEqual(await snapshot(['customers', 'cases', 'messages', 'ai_extractions', 'alerts']), beforeNonbusiness);
    assert(!JSON.stringify(gmailResult.extraction).includes('847201'));
  });

  const config = {channelId: process.env.LINE_CHANNEL_ID!, channelSecret: process.env.LINE_CHANNEL_SECRET!, accessToken: ''};
  const lineEventId = id('line-event');
  const lineMessageId = id('line-message');
  const raw = Buffer.from(JSON.stringify({destination: config.channelId, events: [{type: 'message', webhookEventId: lineEventId, timestamp: Date.now(), source: {type: 'user', userId: 't15-line-sender'}, message: {id: lineMessageId, type: 'text', text: businessText}}]}));
  const signature = createHmac('sha256', config.channelSecret).update(raw).digest('base64');
  const receipt = await line.acceptLineWebhook(raw, signature, config);
  const processed = await line.processPendingLineEvents(config, 20);
  const lineMessage = (await rows('messages', 'WHERE external_message_id=$1', [lineMessageId]))[0];
  const lineCase = lineMessage?.case_id ? await cases.findCaseById(lineMessage.case_id) : null;
  await test('C signed LINE intake and worker preserve connection/external IDs and scope', async () => {
    assert.equal(receipt.acceptedCount, 1); assert.equal(processed[0]?.status, 'processed');
    assert(lineMessage?.case_id && lineCase);
    assert.notEqual(lineCase!.id, gmailCase.id); assert.notEqual(lineCase!.customerId, gmailCase.customerId);
    const stored = (await rows('messages', 'WHERE id=$1', [lineMessage.id]))[0];
    assert.equal(stored.external_message_id, lineMessageId); assert.equal(stored.external_event_id, lineEventId);
    assert.equal(stored.conversation_type, 'user'); assert.equal(stored.external_conversation_id, 't15-line-sender');
  });

  const beforeLineNonbusiness = await snapshot(['customers', 'cases', 'messages', 'ai_extractions', 'alerts']);
  const lineNonbusinessId = id('line-nonbusiness');
  const lineNonbusinessRaw = Buffer.from(JSON.stringify({events: [{type: 'message', webhookEventId: id('line-nonbusiness-event'), timestamp: Date.now(), source: {type: 'user', userId: 't15-line-nonbusiness'}, message: {id: lineNonbusinessId, type: 'text', text: nonbusinessText}}]}));
  await line.acceptLineWebhook(lineNonbusinessRaw, createHmac('sha256', config.channelSecret).update(lineNonbusinessRaw).digest('base64'), config);
  await line.processPendingLineEvents(config, 20);
  await test('D nonbusiness LINE event creates no customer/case/extraction and does not mutate group case', async () => {
    assert.equal((await rows('messages', 'WHERE external_message_id=$1', [lineNonbusinessId])).length, 1);
    const stored = (await rows('messages', 'WHERE external_message_id=$1', [lineNonbusinessId]))[0];
    assert.equal(stored.case_id, null);
    assert.deepEqual(await snapshot(['customers', 'cases', 'ai_extractions', 'alerts']), Object.fromEntries(Object.entries(beforeLineNonbusiness).filter(([key]) => key !== 'messages')));
  });

  const sameName = await importMessage({platform: 'Gmail', senderId: id('same-name'), senderName: company, threadId: id('same-name-thread'), text: businessText, rawPayload: {gmailMessageId: id('same-name-gmail')}});
  assert(sameName.case);
  const operator: LinkingOperator = {id: 't15-human-operator', customerIds: [gmailCase.customerId, lineCase!.customerId], caseIds: [gmailCase.id, lineCase!.id], messageIds: []};
  await cases.updateCaseFields(gmailCase.id, {quoteAmount: 17000, deliverables: [{name: 'Maintained target deliverable', quantity: 1, unit: 'item'}]});
  await db.query('UPDATE cases SET project_item=$2 WHERE id=$1', [gmailCase.id, 'Maintained target project']);
  const originalCaseSnapshot = await snapshot(['cases', 'messages', 'customers']);
  const link = await links.linkMessageToCase(operator, {messageId: lineMessage.id, targetCaseId: gmailCase.id, expectedSourceCaseId: lineCase!.id});
  const proposal = await linking.proposeLinkedMessage(operator, link.id, link.version);
  await test('E linked LINE evidence proposes target-context reviews without merge or origin mutation', async () => {
    assert(proposal.needsHumanReview); assert(proposal.reviewItems.length >= 3);
    assert(proposal.reviewItems.every(item => item.caseId === gmailCase.id && item.contextLinkId === link.id && item.status === 'pending'));
    assert.deepEqual((await snapshot(['cases', 'messages', 'customers'])).messages, originalCaseSnapshot.messages);
    assert.equal((await rows('messages', 'WHERE id=$1', [lineMessage.id]))[0].case_id, lineCase!.id);
    assert.equal((await rows('cases', 'WHERE id=$1', [lineCase!.id]))[0].customer_id, lineCase!.customerId);
    assert.equal((await rows('cases', 'WHERE id=$1', [gmailCase.id]))[0].customer_id, gmailCase.customerId);
  });

  const quote = proposal.reviewItems.find(item => item.field === 'quoteAmount');
  const deliverable = proposal.reviewItems.find(item => item.field === 'deliverables');
  const otherReview = proposal.reviewItems.find(item => item.id !== quote?.id && item.id !== deliverable?.id);
  assert(quote && deliverable && otherReview);
  const applied = await linking.resolveLinkedReview(operator, quote.id, 'apply', undefined, link.version);
  const kept = await linking.resolveLinkedReview(operator, deliverable.id, 'keep', undefined, link.version);
  const edited = await linking.resolveLinkedReview(operator, otherReview.id, 'edit', otherReview.field === 'quoteAmount' ? 31000 : 'T15 human edit', link.version);
  await test('F apply/keep/edit decisions update target only and audit human actor', async () => {
    assert.equal(applied!.item.status, 'applied'); assert.equal(kept!.item.status, 'kept'); assert.equal(edited!.item.status, 'edited');
    assert.equal(applied!.history.actor, operator.id); assert.equal(kept!.history.actor, operator.id); assert.equal(edited!.history.actor, operator.id);
    assert.equal((await rows('ai_review_history', 'WHERE review_item_id=ANY($1::text[])', [[quote.id, deliverable.id, otherReview.id]])).length, 3);
    assert.equal((await rows('messages', 'WHERE id=$1', [lineMessage.id]))[0].case_id, lineCase!.id);
  });

  const staleSource = await importMessage({platform: 'Gmail', senderId: id('stale-source'), senderName: 'T15 stale source', threadId: id('stale-thread'), text: `${company} 詢問品牌短影音合作，預算 42000，交付 3 支影片。`, rawPayload: {gmailMessageId: id('stale-gmail')}});
  assert(staleSource.case);
  const staleOperator: LinkingOperator = {...operator, caseIds: [...operator.caseIds, staleSource.case.id], customerIds: [...operator.customerIds, staleSource.case.customerId]};
  const staleLink = await links.linkMessageToCase(staleOperator, {messageId: staleSource.message.id, targetCaseId: gmailCase.id, expectedSourceCaseId: staleSource.case.id});
  const staleProposal = await linking.proposeLinkedMessage(staleOperator, staleLink.id, staleLink.version);
  const staleReview = staleProposal.reviewItems.find(item => item.field === 'quoteAmount');
  assert(staleReview);
  const staleCase = await rows('cases', 'WHERE id=$1', [gmailCase.id]);
  await db.query('UPDATE cases SET quote_amount=$2 WHERE id=$1', [gmailCase.id, 99999]);
  await test('G stale linked review version and changed baseline return conflict with snapshots preserved', async () => {
    await assert.rejects(() => linking.resolveLinkedReview(staleOperator, staleReview!.id, 'apply', undefined, staleLink.version), error => error instanceof Error && error.constructor.name === 'ReviewConflictError');
    assert.deepEqual((await rows('cases', 'WHERE id=$1', [gmailCase.id]))[0].quote_amount, 99999);
    assert.equal((await rows('ai_review_items', 'WHERE id=$1', [staleReview!.id]))[0].status, 'pending');
    assert.equal(staleCase.length, 1);
  });

  await test('H module query consistency keeps additive links and canonical ownership', async () => {
    const detail = await cases.findCaseDetailById(gmailCase.id); const customer = await customers.findCustomerDetailById(gmailCase.customerId);
    assert(detail && customer); assert.equal(detail.case.id, gmailCase.id); assert(customer.cases.some(item => item.id === gmailCase.id));
    assert.equal((await rows('messages', 'WHERE id=$1', [lineMessage.id]))[0].case_id, lineCase!.id);
    assert.equal((await rows('case_message_links', 'WHERE id=$1', [link.id]))[0].target_case_id, gmailCase.id);
    assert((await reviews.findReviewItemsByMessageId(lineMessage.id)).filter(item => item.contextLinkId === link.id).length >= 3);
  });

  await test('I same-name isolation and irrelevant reply/content boundaries hold', async () => {
    assert.equal(gmailCase.customerName, company); assert.equal(sameName.case!.customerName, company);
    assert.notEqual(gmailCase.customerId, sameName.case!.customerId); assert.notEqual(gmailCase.id, sameName.case!.id);
    assert.notEqual(gmailCase.customerId, lineCase!.customerId); assert.notEqual(gmailCase.id, lineCase!.id);
    assert(!nonbusinessText.includes(String(gmailResult.extraction.summary))); assert(!gmailResult.extraction.suggestedReply.includes('847201'));
    assert.equal((await rows('cases', 'WHERE customer_id=$1', [lineCase!.customerId])).length, 1);
  });
  console.log(`RESULT ${passed} passed; ${failed} failed`);
  if (failed) process.exitCode = 1;
} finally {
  await backendPool?.end();
  for (const client of clients) await client.end();
  for (const name of created.reverse()) { checkDatabaseName(name); await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`); }
  for (const name of created) assert.equal((await admin.query('SELECT 1 FROM pg_database WHERE datname=$1', [name])).rowCount, 0, 'isolated database cleanup failed');
  await admin.end();
  if (created.length) console.log('CLEANUP isolated database absence verified; no children started');
}
