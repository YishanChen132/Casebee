import assert from 'node:assert/strict';
import {spawn, type ChildProcess} from 'node:child_process';
import {createHmac, randomUUID} from 'node:crypto';
import {request} from 'node:http';
import {createServer} from 'node:net';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import type {AiExtraction, CaseDetail, MessageEvent} from '@casebee/shared';

const config = {channelId: 'http-test-channel', channelSecret: 'synthetic-http-line-secret', accessToken: ''};
const runId = `http-${randomUUID()}`;
const business = '\u60a8\u597d\uff0c\u6211\u5011\u60f3\u9080\u8acb\u60a8\u88fd\u4f5c 3 \u652f\u54c1\u724c\u77ed\u5f71\u97f3\u3002\u9810\u7b97\uff1aNT$ 30,000\u3002\u521d\u7a3f\u8acb\u65bc 2026 \u5e74 11 \u6708 15 \u65e5\u524d\u63d0\u4ea4\uff0c\u9810\u8a08 2026 \u5e74 11 \u6708 25 \u65e5\u767c\u5e03\u3002\u8acb\u65bc 2026 \u5e74 10 \u6708 20 \u65e5\u524d\u56de\u8986\u5408\u4f5c\u610f\u9858\u3002';
const event = {type: 'message', webhookEventId: `${runId}-event`, timestamp: Date.parse('2026-10-18T12:00:00Z'),
  source: {type: 'user', userId: `${runId}-user`}, message: {id: `${runId}-message`, type: 'text', text: business},
  deliveryContext: {isRedelivery: false}};
const raw = Buffer.from(JSON.stringify({destination: config.channelId, events: [event]}));
const sign = (bytes: Buffer) => createHmac('sha256', config.channelSecret).update(bytes).digest('base64');

function http(port: number, path: string, body?: Buffer, signature?: string) {
  return new Promise<{status: number; json: any}>((resolve, reject) => {
    const req = request({hostname: '127.0.0.1', port, path, method: body ? 'POST' : 'GET',
      headers: body ? {'Content-Type': 'application/json', 'Content-Length': body.length,
        ...(signature === undefined ? {} : {'x-line-signature': signature})} : {}}, res => {
      const chunks: Buffer[] = [];
      res.on('data', chunk => chunks.push(Buffer.from(chunk)));
      res.on('error', reject);
      res.on('end', () => {
        try {resolve({status: res.statusCode ?? 0, json: JSON.parse(Buffer.concat(chunks).toString('utf8'))});}
        catch (error) {reject(error);}
      });
    });
    req.setTimeout(3000, () => req.destroy(new Error('Local HTTP timeout')));
    req.on('error', reject);
    req.end(body);
  });
}

async function stop(child: ChildProcess) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>(resolve => child.once('exit', () => resolve()));
  child.kill('SIGTERM');
  const timer = setTimeout(() => child.kill('SIGKILL'), 3000);
  try {await exited;} finally {clearTimeout(timer);}
}

async function start(secret: string, environment: NodeJS.ProcessEnv) {
  const reservation = createServer();
  await new Promise<void>((resolve, reject) => {
    reservation.once('error', reject);
    reservation.listen(0, '127.0.0.1', resolve);
  });
  const address = reservation.address();
  assert(address && typeof address !== 'string');
  const port = address.port;
  await new Promise<void>((resolve, reject) => reservation.close(error => error ? reject(error) : resolve()));
  const require = createRequire(import.meta.url);
  const child = spawn(process.execPath, [require.resolve('tsx/cli'), fileURLToPath(new URL('../server.ts', import.meta.url))], {
    cwd: fileURLToPath(new URL('../../', import.meta.url)),
    env: {...environment, API_PORT: String(port), LINE_CHANNEL_SECRET: secret}, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  let spawnError: Error | undefined;
  child.on('error', error => {spawnError = error;});
  child.stdout!.on('data', chunk => {output = (output + String(chunk)).slice(-16000);});
  child.stderr!.on('data', chunk => {output = (output + String(chunk)).slice(-16000);});
  try {
    const deadline = Date.now() + 20000;
    // Never probe a port until this child confirms its own successful listen.
    // An occupied-port race therefore fails without connecting to the other app.
    while (!output.includes(`Casebee API listening on http://localhost:${port}`)) {
      if (spawnError) throw spawnError;
      assert(child.exitCode === null && child.signalCode === null, 'Child exited before listening (possibly occupied port)');
      assert(Date.now() < deadline, 'Child did not announce listening');
      await delay(50);
    }
    while (Date.now() < deadline) {
      assert(child.exitCode === null && child.signalCode === null, 'Child exited before health readiness');
      const health = await http(port, '/api/health');
      if (health.status === 200) {
        assert.equal(health.json.status, 'ok');
        assert.equal(health.json.service, 'casebee-api');
        assert.equal(health.json.database.status, 'connected');
        return {child, port};
      }
      await delay(100);
    }
    assert.fail('Application health readiness timed out');
  } catch (error) {
    await stop(child);
    throw error;
  }
}

// Check the entire object, not just the selected business fields, for lossy JSON values.
function serializable(value: unknown) {
  assert.deepEqual(JSON.parse(JSON.stringify(value)), value);
}

function extractionSchema(value: AiExtraction) {
  for (const key of ['clientName', 'projectItem', 'expectedDeadline', 'submissionDeadline', 'publishDeadline', 'deliverablesSource', 'nextAction', 'nextActionSource'] as const) {
    assert(value[key] === null || typeof value[key] === 'string', key);
  }
  assert(value.quoteAmount === null || typeof value.quoteAmount === 'number');
  for (const key of ['intent', 'caseStatus', 'summary', 'suggestedReply'] as const) assert.equal(typeof value[key], 'string', key);
  for (const key of ['requiredMaterials', 'providedMaterials', 'missingFields'] as const) {
    assert(Array.isArray(value[key]) && value[key].every(item => typeof item === 'string'), key);
  }
  assert(value.deliverables === null || Array.isArray(value.deliverables));
  for (const item of value.deliverables ?? []) {
    assert.equal(typeof item.name, 'string');
    assert(item.quantity === null || typeof item.quantity === 'number');
    assert(item.unit === null || typeof item.unit === 'string');
  }
  serializable(value);
}

function messageSchema(value: MessageEvent, connectionId: string, caseId: string) {
  for (const key of ['id', 'senderId', 'senderName', 'text', 'timestamp', 'threadId', 'replyStatus', 'replyStatusUpdatedAt', 'replyStatusSource'] as const) assert.equal(typeof value[key], 'string', key);
  assert.equal(value.platform, 'LINE');
  assert.equal(value.connectionId, connectionId);
  assert.equal(value.externalMessageId, event.message.id);
  assert.equal(value.externalEventId, event.webhookEventId);
  assert.equal(value.conversationType, 'user');
  assert.equal(value.externalConversationId, event.source.userId);
  assert.equal(value.senderId, event.source.userId);
  assert.equal(value.senderName, event.source.userId, 'No-token profile fallback');
  assert.equal(value.text, business);
  assert.equal(value.timestamp, new Date(event.timestamp).toISOString());
  assert.equal(value.caseId, caseId);
  serializable(value);
}

function r02(value: Pick<AiExtraction, 'quoteAmount' | 'projectItem' | 'deliverables' | 'submissionDeadline' | 'publishDeadline' | 'nextAction'>) {
  assert.equal(value.quoteAmount, 30000);
  assert(value.projectItem?.includes('\u77ed\u5f71\u97f3'));
  assert.equal(value.deliverables?.[0].quantity, 3);
  assert.match(value.submissionDeadline ?? '', /11[\/-]15/);
  assert.match(value.publishDeadline ?? '', /11[\/-]25/);
  assert.equal(value.nextAction, '\u56de\u8986\u5408\u4f5c\u610f\u9858');
}

async function main() {
  assert.equal(process.env.CASEBEE_TEST_MODE, 'true', 'Requires CASEBEE_TEST_MODE=true');
  const database = process.env.CASEBEE_TEST_DATABASE_ID;
  assert(database && /^casebee_line_test_[A-Za-z0-9_]+$/.test(database), 'Requires CASEBEE_TEST_DATABASE_ID prefix casebee_line_test_');
  const databaseUrl = process.env.DATABASE_URL;
  assert(databaseUrl, 'Requires an explicit DATABASE_URL');
  const url = new URL(databaseUrl);
  assert(['postgres:', 'postgresql:'].includes(url.protocol));
  assert.equal(decodeURIComponent(url.pathname.slice(1)), database);
  const isolated = {CASEBEE_TEST_MODE: 'true', CASEBEE_TEST_DATABASE_ID: database, DATABASE_URL: databaseUrl,
    AI_PROVIDER: 'rule', BUSINESS_REGISTRY_PROVIDER: 'mock', LINE_WORKER_ENABLED: 'false',
    LINE_CHANNEL_ID: config.channelId, LINE_CHANNEL_SECRET: config.channelSecret, LINE_CHANNEL_ACCESS_TOKEN: '',
    GMAIL_AUTO_POLL_ENABLED: 'false', GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '', GOOGLE_REDIRECT_URI: '',
    OPENAI_API_KEY: '', GEMINI_API_KEY: ''};
  const saved = Object.fromEntries(Object.keys(isolated).map(key => [key, process.env[key]]));
  Object.assign(process.env, isolated);
  const {pool} = await import('../db/pool.js');
  const children: ChildProcess[] = [];
  const originalFetch = globalThis.fetch;
  let outboundCalls = 0;
  globalThis.fetch = async () => {outboundCalls++; throw new Error('External network disabled in local HTTP acceptance');};
  try {
    assert.equal((await pool.query('SELECT current_database() AS name')).rows[0].name, database, 'Verify database before any writes or server startup');
    // Read-only prerequisites. Parent owns migrations, database creation and disposal.
    await pool.query('SELECT connection_id, external_message_id, external_event_id, conversation_type, external_conversation_id FROM messages LIMIT 0');
    await pool.query('SELECT connection_id, external_sender_id FROM customers LIMIT 0');
    await pool.query('SELECT external_account_id FROM platform_connections LIMIT 0');
    await pool.query('SELECT next_attempt_at, status FROM line_webhook_events LIMIT 0');
    await pool.query('SELECT event_source, review_reason, review_item_ids FROM ai_extractions LIMIT 0');
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM platform_connections WHERE platform='LINE'")).rows[0].n, 0, 'Requires fresh LINE fixtures');
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM line_webhook_events')).rows[0].n, 0);
    const counts = async () => Promise.all(['cases', 'messages', 'customers', 'ai_extractions', 'line_webhook_events'].map(async table => ({table, n: (await pool.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n})));
    const before = await counts();
    const environment: NodeJS.ProcessEnv = {...isolated, NODE_ENV: 'test'};
    for (const key of ['PATH', 'Path', 'HOME', 'USERPROFILE', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR']) if (process.env[key] !== undefined) environment[key] = process.env[key];
    const server = await start(config.channelSecret, environment);
    children.push(server.child);
    const post = (body: Buffer, signature?: string) => http(server.port, '/api/webhooks/line', body, signature);
    assert.equal((await post(raw)).status, 401);
    assert.equal((await post(raw, 'invalid')).status, 401);
    assert.equal((await post(Buffer.concat([raw, Buffer.from('\n')]), sign(raw))).status, 401, 'Exact-byte mutation must fail');
    const invalidJson = Buffer.from('{');
    assert.equal((await post(invalidJson, sign(invalidJson))).status, 400);
    assert.deepEqual(await counts(), before, 'Rejected requests cannot write core rows or receipts');

    // Opt in when the isolated DB role can create functions/triggers.
    const simulateFailure = process.env.CASEBEE_TEST_INTAKE_FAILURE === 'true';
    if (simulateFailure) {
      const name = `line_http_${randomUUID().replaceAll('-', '')}`;
      try {
        await pool.query(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic_intake_failure'; END $$`);
        await pool.query(`CREATE TRIGGER ${name} BEFORE INSERT ON line_webhook_events FOR EACH ROW EXECUTE FUNCTION ${name}()`);
        assert.equal((await post(raw, sign(raw))).status, 503, 'Failed intake must not ACK');
        assert.deepEqual(await counts(), before, 'Failed intake has no receipt or core writes');
      } finally {
        await pool.query(`DROP TRIGGER IF EXISTS ${name} ON line_webhook_events`);
        await pool.query(`DROP FUNCTION IF EXISTS ${name}()`);
      }
    }
    const accepted = await post(raw, sign(raw));
    assert.equal(accepted.status, 200);
    assert.equal(accepted.json.ok, true);
    assert.equal(accepted.json.receivedCount, 1);
    assert.equal(accepted.json.acceptedCount, 1);
    const connectionId: string = accepted.json.connectionId;
    assert.equal(typeof connectionId, 'string');
    const receipt = async () => {
      const found = await pool.query('SELECT * FROM line_webhook_events WHERE connection_id=$1 AND external_event_id=$2', [connectionId, event.webhookEventId]);
      assert.equal(found.rows.length, 1);
      return found.rows[0];
    };
    assert.equal((await receipt()).status, 'received', 'HTTP ACK must have a durable received row before processing');
    assert.equal((await receipt()).message_id, null);
    for (const entry of await counts()) if (entry.table !== 'line_webhook_events') assert.equal(entry.n, before.find(item => item.table === entry.table)!.n);
    const duplicate = await post(raw, sign(raw));
    assert.equal(duplicate.status, 200);
    assert.equal(duplicate.json.acceptedCount, 0);
    assert.equal(duplicate.json.duplicateCount, 1);
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM line_webhook_events')).rows[0].n, 1);
    assert.equal((await receipt()).status, 'received');
    const line = await import('../services/lineService.js');
    const processed = await line.processPendingLineEvents(config);
    assert.equal(processed.length, 1);
    assert.equal(processed[0].status, 'processed');
    assert.deepEqual(await line.processPendingLineEvents(config), []);
    const durable = await receipt();
    assert.equal(durable.status, 'processed');
    assert.equal(durable.attempts, 1);
    assert.equal(durable.external_message_id, event.message.id);
    assert.equal(durable.conversation_type, 'user');
    assert.equal(durable.external_conversation_id, event.source.userId);
    assert.equal(durable.sender_id, event.source.userId);
    assert.equal(durable.text_content, business);
    const messages = await pool.query('SELECT * FROM messages WHERE connection_id=$1', [connectionId]);
    assert.equal(messages.rows.length, 1);
    const message = messages.rows[0];
    assert.equal(durable.message_id, message.id);
    assert(message.case_id);
    for (const entry of await counts()) assert.equal(entry.n, before.find(item => item.table === entry.table)!.n + 1, `Exactly one new ${entry.table} row`);
    const listed = await http(server.port, '/api/messages');
    assert.equal(listed.status, 200);
    assert(Array.isArray(listed.json.data));
    const matching = listed.json.data.filter((item: MessageEvent) => item.id === message.id);
    assert.equal(matching.length, 1);
    messageSchema(matching[0], connectionId, message.case_id);
    const response = await http(server.port, `/api/cases/${encodeURIComponent(message.case_id)}/details`);
    assert.equal(response.status, 200);
    const detail: CaseDetail = response.json.data;
     assert.deepEqual(Object.keys(detail).sort(), ['case', 'messages', 'alerts', 'aiExtractions', 'businessProfile', 'businessRiskScore', 'similarCases'].sort());
    serializable(detail);
    assert.equal(detail.case.id, message.case_id);
    assert.equal(detail.case.platform, 'LINE');
    for (const key of ['id', 'code', 'customerId', 'customerName', 'title', 'status', 'caseStage', 'projectItem', 'summary', 'riskLevel', 'createdAt', 'updatedAt'] as const) assert.equal(typeof detail.case[key], 'string', key);
    // The case carries the same extraction fields except intent/suggestedReply/caseStatus.
    extractionSchema({...detail.case, clientName: detail.case.customerName, intent: '', caseStatus: detail.case.status, suggestedReply: ''});
    r02(detail.case);
    assert.equal(detail.messages.length, 1);
    messageSchema(detail.messages[0], connectionId, message.case_id);
     assert.equal(detail.aiExtractions.length, 1);
     extractionSchema(detail.aiExtractions[0]);
     r02(detail.aiExtractions[0]);
     assert.equal(detail.businessProfile, null);
     assert.equal(detail.businessRiskScore, null);
     for (const key of ['alerts', 'similarCases'] as const) assert(Array.isArray(detail[key]), key);
    const statusResponse = await http(server.port, '/api/integrations/line/status');
    assert.equal(statusResponse.status, 200);
    const status = await line.getLineStatus();
    assert.deepEqual(statusResponse.json.data, status);
    assert.deepEqual(Object.keys(status).sort(), ['configured', 'channelId', 'connectionId', 'profileLookupConfigured', 'lastProcessedAt', 'pendingCount', 'failedCount'].sort(), 'Status must not expose credential fields');
    assert.equal(status.configured, true);
    assert.equal(status.connectionId, connectionId);
    assert.equal(status.channelId, config.channelId);
    assert.equal(status.profileLookupConfigured, false);
    assert.equal(status.pendingCount, 0);
    assert.equal(status.failedCount, 0);
    assert.equal(typeof status.lastProcessedAt, 'string');
    assert(!JSON.stringify(status).includes(config.channelSecret));
    serializable(status);
    const unconfigured = await start('', environment);
    children.push(unconfigured.child);
    const beforeMissingSecret = await counts();
    const inboxBeforeMissingSecret = (await pool.query('SELECT * FROM line_webhook_events ORDER BY id')).rows;
    assert.equal((await http(unconfigured.port, '/api/webhooks/line', raw, sign(raw))).status, 503);
    const newRaw = Buffer.from(JSON.stringify({destination: config.channelId, events: [{...event,
      webhookEventId: `${runId}-missing-secret`, message: {...event.message, id: `${runId}-missing-secret-message`}}]}));
    assert.equal((await http(unconfigured.port, '/api/webhooks/line', newRaw, sign(newRaw))).status, 503);
    assert.deepEqual(await counts(), beforeMissingSecret);
    assert.deepEqual((await pool.query('SELECT * FROM line_webhook_events ORDER BY id')).rows, inboxBeforeMissingSecret, 'Missing secret must not update even an existing receipt');
    assert.equal(outboundCalls, 0);
    console.log(JSON.stringify({ok: true, acceptance: 'mock/signed local HTTP', database, runId,
      coverage: ['actual tsx server and health readiness', 'missing/invalid/exact-byte signatures', 'signed invalid JSON',
        'durable received-before-processing ACK', 'duplicate receipt persists once', 'manual real-core R02 extraction: one case/message',
        'HTTP messages LINE metadata and full case detail JSON', 'credential-free LINE status', 'separate missing-secret server returns 503 without writes',
        'no Gmail/LINE outbound'], intakeFailureRetry: simulateFailure ? '503 without receipt then retry 200' : 'not requested'}, null, 2));
  } finally {
    try {await Promise.all(children.map(stop));}
    finally {
      globalThis.fetch = originalFetch;
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
      await pool.end();
    }
  }
}

main().catch(error => {console.error(error); process.exitCode = 1;});
