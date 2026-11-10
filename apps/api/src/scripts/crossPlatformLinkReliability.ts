import assert from 'node:assert/strict';
import {spawn, type ChildProcess} from 'node:child_process';
import {createHmac, randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import {createRequire, syncBuiltinESMExports} from 'node:module';
import {createServer} from 'node:net';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath, pathToFileURL} from 'node:url';
import dotenv from 'dotenv';
import type {LinkingOperator} from '../services/linkingAuthorization.js';

// Run only against a parent-created, fully migrated, disposable database.
// This script deliberately leaves its fixtures for inspection and parent disposal.
const runId = `links-${randomUUID()}`;
const token = `synthetic-${randomUUID()}`;
const restrictedToken = `restricted-${randomUUID()}`;
const peerToken = `peer-${randomUUID()}`;
const config = {channelId: `${runId}-channel`, channelSecret: 'synthetic-link-webhook-secret', accessToken: ''};
const business = '\u9700\u8981 3 \u652f\u54c1\u724c\u77ed\u5f71\u97f3\uff0c\u9810\u7b97 30000\u3002';
const results: string[] = [];

function request(port: number, path: string, body?: unknown, credential?: string) {
  return new Promise<{status: number; json: any}>((resolve, reject) => {
    const bytes = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    const req = http.request({hostname: '127.0.0.1', port, path, method: bytes ? 'POST' : 'GET', headers: {
      ...(bytes ? {'content-type': 'application/json', 'content-length': bytes.length} : {}),
      ...(credential ? {authorization: `Bearer ${credential}`} : {}),
    }}, response => {
      const chunks: Buffer[] = [];
      response.on('data', chunk => chunks.push(Buffer.from(chunk)));
      response.on('error', reject);
      response.on('end', () => {
        try {resolve({status: response.statusCode ?? 0, json: JSON.parse(Buffer.concat(chunks).toString())});}
        catch (error) {reject(error);}
      });
    });
    req.setTimeout(5000, () => req.destroy(new Error('Local HTTP timeout')));
    req.on('error', reject);
    req.end(bytes);
  });
}

async function stop(child: ChildProcess) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>(resolve => child.once('exit', () => resolve()));
  child.kill('SIGTERM');
  const timer = setTimeout(() => child.kill('SIGKILL'), 3000);
  try {await exited;} finally {clearTimeout(timer);}
}

// Also installed in the actual server child, before any application imports.
function blockNetwork() {
  globalThis.fetch = async () => {throw new Error('Outbound fetch prohibited by link reliability harness');};
  for (const transport of [http, https]) {
    for (const method of ['request', 'get'] as const) {
      const original = transport[method];
      (transport as any)[method] = (...args: any[]) => {
        const input = args[0];
        const host = typeof input === 'string' || input instanceof URL ? new URL(input).hostname : input?.hostname ?? input?.host;
        if (host !== '127.0.0.1' && host !== 'localhost' && host !== '[::1]') throw new Error('Outbound HTTP prohibited by link reliability harness');
        return Reflect.apply(original, transport, args);
      };
    }
  }
  syncBuiltinESMExports();
}

async function start(environment: NodeJS.ProcessEnv) {
  const reservation = createServer();
  await new Promise<void>((resolve, reject) => {reservation.once('error', reject); reservation.listen(0, '127.0.0.1', resolve);});
  const address = reservation.address();
  assert(address && typeof address !== 'string');
  const port = address.port;
  await new Promise<void>((resolve, reject) => reservation.close(error => error ? reject(error) : resolve()));
  const require = createRequire(import.meta.url);
  const preload = `import dotenv from ${JSON.stringify(pathToFileURL(require.resolve('dotenv')).href)};
    import http from 'node:http'; import https from 'node:https';
    import {syncBuiltinESMExports} from 'node:module';
    dotenv.config = () => ({parsed: {}});
    globalThis.fetch = async () => {throw new Error('Outbound fetch prohibited');};
    for (const transport of [http, https]) for (const method of ['request', 'get']) {
      const original = transport[method];
      transport[method] = (...args) => {
        const input = args[0];
        const host = typeof input === 'string' || input instanceof URL ? new URL(input).hostname : input?.hostname ?? input?.host;
        if (!['127.0.0.1', 'localhost', '[::1]'].includes(host)) throw new Error('Outbound HTTP prohibited');
        return Reflect.apply(original, transport, args);
      };
    }
    syncBuiltinESMExports();`;
  const child = spawn(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(preload)}`,
    require.resolve('tsx/cli'), fileURLToPath(new URL('../server.ts', import.meta.url))], {
    cwd: fileURLToPath(new URL('../../', import.meta.url)), env: {...environment, API_PORT: String(port)},
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  let spawnError: Error | undefined;
  child.on('error', error => {spawnError = error;});
  child.stdout!.on('data', chunk => {output = (output + String(chunk)).slice(-16000);});
  child.stderr!.on('data', chunk => {output = (output + String(chunk)).slice(-16000);});
  try {
    const deadline = Date.now() + 20000;
    // Wait for this child's listen announcement, never probe a possibly unrelated server.
    while (!output.includes(`Casebee API listening on http://localhost:${port}`)) {
      if (spawnError) throw spawnError;
      assert(child.exitCode === null && child.signalCode === null, 'Server exited before listen');
      assert(Date.now() < deadline, 'Server listen timeout');
      await delay(50);
    }
    const health = await request(port, '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.database.status, 'connected');
    return {child, port};
  } catch (error) {await stop(child); throw error;}
}

async function main() {
  assert.equal(process.env.CASEBEE_TEST_MODE, 'true', 'Requires CASEBEE_TEST_MODE=true; no writes performed');
  const database = process.env.CASEBEE_TEST_DATABASE_ID;
  assert(database && /^casebee_link_test_[A-Za-z0-9_]+$/.test(database), 'Requires CASEBEE_TEST_DATABASE_ID prefix casebee_link_test_');
  const databaseUrl = process.env.DATABASE_URL;
  assert(databaseUrl, 'Requires explicitly supplied DATABASE_URL');
  const url = new URL(databaseUrl);
  assert(['postgres:', 'postgresql:'].includes(url.protocol));
  assert.equal(decodeURIComponent(url.pathname.slice(1)), database);
  assert(!url.searchParams.has('options'), 'DATABASE_URL options cannot override database scope');
  const environment: NodeJS.ProcessEnv = {
    NODE_ENV: 'test', CASEBEE_TEST_MODE: 'true', CASEBEE_TEST_DATABASE_ID: database, DATABASE_URL: databaseUrl,
    AI_PROVIDER: 'rule', BUSINESS_REGISTRY_PROVIDER: 'mock', GMAIL_AUTO_POLL_ENABLED: 'false', LINE_WORKER_ENABLED: 'false',
    LINE_CHANNEL_ID: config.channelId, LINE_CHANNEL_SECRET: config.channelSecret, LINE_CHANNEL_ACCESS_TOKEN: '',
    GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '', GOOGLE_REDIRECT_URI: '', OPENAI_API_KEY: '', GEMINI_API_KEY: '',
    CROSS_PLATFORM_LINK_OPERATORS: '',
  };
  // Do not inherit NODE_OPTIONS, provider credentials, or a user's operator configuration.
  for (const key of ['PATH', 'Path', 'HOME', 'USERPROFILE', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR']) {
    if (process.env[key] !== undefined) environment[key] = process.env[key];
  }
  const saved = {...process.env};
  const originalConfig = dotenv.config;
  const originalFetch = globalThis.fetch;
  const originalHttp = {request: http.request, get: http.get};
  const originalHttps = {request: https.request, get: https.get};
  const children: ChildProcess[] = [];
  let pool: typeof import('../db/pool.js').pool | undefined;
  try {
    for (const key of Object.keys(process.env)) delete process.env[key];
    Object.assign(process.env, environment);
    dotenv.config = () => ({parsed: {}});
    blockNetwork();
    pool = (await import('../db/pool.js')).pool;
    const db = pool;
    assert.equal((await db.query('SELECT current_database() AS name')).rows[0].name, database);
    await db.query('SELECT identity_key, source_message_id, identity_connection_id, original_customer_id, target_customer_id, active, version, activated_by, revoked_by FROM customer_identity_links LIMIT 0');
    await db.query('SELECT message_id, original_case_id, target_case_id, active, version FROM case_message_links LIMIT 0');
    await db.query('SELECT identity_link_id, case_link_id, action, actor, version, details FROM cross_platform_link_history LIMIT 0');
    await db.query('SELECT analysis_case_id, case_message_link_id, event_source, review_reason, review_item_ids FROM ai_extractions LIMIT 0');
    await db.query('SELECT context_active, context_link_id, extraction_id, dedup_key FROM ai_review_items LIMIT 0');
    await db.query('SELECT connection_id, external_message_id, external_event_id, external_conversation_id, conversation_type FROM messages LIMIT 0');
    await db.query('SELECT connection_id, external_sender_id FROM customers LIMIT 0');
    await db.query('SELECT next_attempt_at FROM line_webhook_events LIMIT 0');
    const tables = ['customers', 'cases', 'messages', 'platform_connections', 'line_webhook_events', 'ai_extractions', 'ai_review_items', 'ai_review_history', 'alerts', 'customer_identity_links', 'case_message_links', 'cross_platform_link_history'];
    for (const table of tables) assert.equal((await db.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n, 0, `Requires fresh migrated database: ${table}`);
    results.push('Fail-closed environment, database identity, migration 007 columns and empty fixture preflight');

    const links = await import('../repositories/crossPlatformLinksRepository.js');
    const service = await import('../services/crossPlatformLinkingService.js');
    const reviews = await import('../repositories/aiReviewRepository.js');
    const cases = await import('../repositories/casesRepository.js');
    const {importMessage} = await import('../services/messageImportService.js');
    const line = await import('../services/lineService.js');
    const {createMessage} = await import('../repositories/messagesRepository.js');
    const gmail = await importMessage({platform: 'Gmail', senderId: `${runId}@example.test`, senderName: 'Synthetic Email Alias',
      threadId: `${runId}-gmail-thread`, text: business, rawPayload: {gmailMessageId: `${runId}-gmail-id`, synthetic: true}});
    const event = {type: 'message', webhookEventId: `${runId}-event`, timestamp: Date.parse('2026-10-18T12:00:00Z'),
      source: {type: 'user', userId: `${runId}-line-alias`}, message: {id: `${runId}-line-message`, type: 'text', text: business}};
    const raw = Buffer.from(JSON.stringify({destination: config.channelId, events: [event]}));
    assert.equal((await line.acceptLineWebhook(raw, createHmac('sha256', config.channelSecret).update(raw).digest('base64'), config)).acceptedCount, 1);
    const processed = await line.processPendingLineEvents(config, 100);
    assert.equal(processed.length, 1);
    assert.equal(processed[0].status, 'processed');
    const source = (await db.query('SELECT * FROM messages WHERE external_message_id=$1', [event.message.id])).rows[0];
    assert(source?.case_id);
    const sourceCase = await cases.findCaseById(source.case_id);
    assert(sourceCase);
    assert.notEqual(source.sender_name, gmail.message.senderName);
    assert.notEqual(sourceCase.customerId, gmail.case.customerId);
    const sameName = await importMessage({platform: 'Gmail', senderId: `${runId}-different@example.test`, senderName: source.sender_name,
      threadId: `${runId}-same-name-thread`, text: business});
    assert.notEqual(sameName.case.customerId, sourceCase.customerId);
    assert.notEqual(sameName.case.id, source.case_id);
    const unassigned = await createMessage({platform: 'Gmail', senderId: `${runId}-unassigned@example.test`, senderName: 'Synthetic unassigned', text: 'Hello'});
    const op: LinkingOperator = {id: 'synthetic-link-operator', customerIds: [sourceCase.customerId, gmail.case.customerId, sameName.case.customerId],
      caseIds: [source.case_id, gmail.case.id, sameName.case.id], messageIds: [unassigned.id]};
    const restricted: LinkingOperator = {id: 'synthetic-restricted-operator', customerIds: [], caseIds: [], messageIds: []};
    const identityInput = {sourceMessageId: source.id, targetCustomerId: gmail.case.customerId, expectedSourceCaseId: source.case_id};
    const caseInput = {messageId: source.id, targetCaseId: gmail.case.id, expectedSourceCaseId: source.case_id};
    const snapshot = async (names = tables): Promise<Record<string, Record<string, any>[]>> => Object.fromEntries(await Promise.all(names.map(async table => [table, (await db.query(`SELECT * FROM ${table} ORDER BY id`)).rows])));
    const origins = await snapshot(['customers', 'messages', 'platform_connections']);
    const originalCases = await snapshot(['cases']);
    results.push('Actual signed LINE intake and worker, main Gmail import, distinct aliases and no same-name auto-merge');

    async function unchanged(work: () => Promise<unknown>) {
      const before = await snapshot();
      await work();
      assert.deepEqual(await snapshot(), before, 'Rejected operation must have no persisted changes');
    }
    const status = (code: number) => (error: unknown) => !!error && typeof error === 'object' && 'statusCode' in error && error.statusCode === code;
    let identity = (await Promise.all(Array.from({length: 8}, () => links.linkCustomerIdentity(op, identityInput))))[0];
    let link = (await Promise.all(Array.from({length: 8}, () => links.linkMessageToCase(op, caseInput))))[0];
    assert.equal(identity.originalCustomerId, sourceCase.customerId);
    assert.equal(identity.targetCustomerId, gmail.case.customerId);
    assert.equal(link.originalCaseId, source.case_id);
    assert.equal(link.targetCaseId, gmail.case.id);
    for (const [table, historyColumn, value] of [['customer_identity_links', 'identity_link_id', identity.id], ['case_message_links', 'case_link_id', link.id]]) {
      assert.equal((await db.query(`SELECT count(*)::int AS n FROM ${table} WHERE active`)).rows[0].n, 1);
      assert.equal((await db.query(`SELECT count(*)::int AS n FROM cross_platform_link_history WHERE ${historyColumn}=$1`, [value])).rows[0].n, 1);
    }
    await unchanged(async () => {
      for (const calls of [
        [() => links.linkCustomerIdentity(op, identityInput), () => links.linkCustomerIdentity(op, {...identityInput, targetCustomerId: sameName.case.customerId})],
        [() => links.linkMessageToCase(op, caseInput), () => links.linkMessageToCase(op, {...caseInput, targetCaseId: sameName.case.id})],
      ]) {
        const raced = await Promise.allSettled(calls.map(call => call()));
        assert.equal(raced[0].status, 'fulfilled');
        assert(raced[1].status === 'rejected' && status(409)(raced[1].reason));
      }
      await assert.rejects(() => links.linkCustomerIdentity(op, {...identityInput, targetCustomerId: sameName.case.customerId}), status(409));
      await assert.rejects(() => links.linkMessageToCase(op, {...caseInput, targetCaseId: sameName.case.id}), status(409));
      await assert.rejects(() => links.linkCustomerIdentity(op, {...identityInput, expectedSourceCaseId: null}), status(409));
      await assert.rejects(() => links.linkMessageToCase(op, {...caseInput, expectedSourceCaseId: null}), status(409));
      await assert.rejects(() => links.unlinkCrossPlatformLink(op, 'case', link.id, 99), status(409));
      await assert.rejects(() => service.proposeLinkedMessage(op, link.id, 99), status(409));
    });
    results.push('Concurrent/repeated calls: one active link and one history; competing targets and stale snapshots/versions reject without changes');

    for (const kind of ['identity', 'case'] as const) {
      const initial = kind === 'identity' ? identity : link;
      const revoked = await links.unlinkCrossPlatformLink(op, kind, initial.id, initial.version);
      assert.equal(revoked.version, 2);
      assert.equal(revoked.active, false);
      assert.deepEqual(await links.unlinkCrossPlatformLink(op, kind, initial.id, initial.version), revoked);
      await unchanged(async () => {
        await assert.rejects(() => kind === 'identity' ? links.linkCustomerIdentity(op, identityInput) : links.linkMessageToCase(op, caseInput), status(409));
        const table = kind === 'identity' ? 'customer_identity_links' : 'case_message_links';
        const persisted = (await db.query(`SELECT active, version FROM ${table} WHERE id=$1`, [initial.id])).rows[0];
        assert.deepEqual(persisted, {active: false, version: revoked.version});
      });
      const other = kind === 'identity'
        ? await links.linkCustomerIdentity(op, {...identityInput, targetCustomerId: sameName.case.customerId})
        : await links.linkMessageToCase(op, {...caseInput, targetCaseId: sameName.case.id});
      await links.unlinkCrossPlatformLink(op, kind, other.id, other.version);
      const restored = kind === 'identity'
        ? await links.linkCustomerIdentity(op, {...identityInput, expectedLinkVersion: revoked.version})
        : await links.linkMessageToCase(op, {...caseInput, expectedLinkVersion: revoked.version});
      assert.equal(restored.id, initial.id);
      assert.equal(restored.version, 3);
      if (kind === 'identity') identity = restored as typeof identity; else link = restored as typeof link;
    }
    await unchanged(async () => {
      await assert.rejects(() => links.linkCustomerIdentity(op, identityInput), status(409));
      await assert.rejects(() => links.linkMessageToCase(op, caseInput), status(409));
      await assert.rejects(() => links.linkCustomerIdentity(op, {...identityInput, expectedLinkVersion: 1}), status(409));
      await assert.rejects(() => links.linkMessageToCase(op, {...caseInput, expectedLinkVersion: 1}), status(409));
      for (const scoped of [{...op, customerIds: []}, {...op, caseIds: []}, restricted]) {
        await assert.rejects(() => links.linkCustomerIdentity(scoped, {...identityInput, expectedLinkVersion: identity.version}), status(403));
        await assert.rejects(() => links.linkMessageToCase(scoped, {...caseInput, expectedLinkVersion: link.version}), status(403));
        await assert.rejects(() => links.unlinkCrossPlatformLink(scoped, 'case', link.id, link.version), status(403));
        await assert.rejects(() => service.proposeLinkedMessage(scoped, link.id, link.version), status(403));
      }
      await assert.rejects(() => links.linkCustomerIdentity({...op, messageIds: []}, {sourceMessageId: unassigned.id, targetCustomerId: gmail.case.customerId, expectedSourceCaseId: null}), status(403));
    });
    assert.deepEqual(await snapshot(['customers', 'messages', 'platform_connections']), origins);
    assert.deepEqual(await snapshot(['cases']), originalCases, 'Link, undo and retarget must not overwrite any original case fields');
    results.push('Old create-payload replay after unlink rejects without reactivation; observed-version undo/retarget/relink and permission failures');

    await cases.updateCaseFields(gmail.case.id, {quoteAmount: 17000,
      deliverables: [{name: 'Synthetic manual deliverable', quantity: 7, unit: 'item'}]});
    await db.query('UPDATE cases SET project_item=$2 WHERE id=$1', [gmail.case.id, 'Synthetic manually maintained project']);
    const beforeProposal = await snapshot(['cases']);
    const originalSourceDetail = await cases.findCaseDetailById(source.case_id);
    assert(originalSourceDetail);
    const proposal = await service.proposeLinkedMessage(op, link.id, link.version);
    assert(proposal.needsHumanReview);
    assert(proposal.reviewItems.length >= 3, 'Fixture must exercise apply, keep and pending revoke');
    const quote = proposal.reviewItems.find(item => item.field === 'quoteAmount');
    const deliverables = proposal.reviewItems.find(item => item.field === 'deliverables');
    const pending = proposal.reviewItems.find(item => item.id !== quote?.id && item.id !== deliverables?.id);
    assert(quote && deliverables && pending);
    for (const review of proposal.reviewItems) {
      assert.equal(review.caseId, gmail.case.id);
      assert.equal(review.contextLinkId, link.id);
      assert.equal(review.status, 'pending');
      assert(review.alertId);
    }
    const extraction = (await db.query('SELECT * FROM ai_extractions WHERE id=$1', [proposal.extractionId])).rows[0];
    assert.equal(extraction.analysis_case_id, gmail.case.id);
    assert.equal(extraction.case_message_link_id, link.id);
    assert.match(extraction.review_reason, /^manual_link_proposal:/);
    assert.deepEqual(await snapshot(['cases']), beforeProposal, 'Proposing must not overwrite even manual fields');
    const repeated = await service.proposeLinkedMessage(op, link.id, link.version);
    assert.deepEqual(repeated.reviewItems.map(item => item.id).sort(), proposal.reviewItems.map(item => item.id).sort());
    results.push('Explicit proposal uses target-context extraction, existing deduplicated reviews/alerts and preserves all case fields');

    const peer = {...op, id: 'synthetic-peer-operator'};
    environment.CROSS_PLATFORM_LINK_OPERATORS = JSON.stringify([{...op, token}, {...restricted, token: restrictedToken}, {...peer, token: peerToken}]);
    const server = await start(environment); children.push(server.child);
    const disabled = await start({...environment, CROSS_PLATFORM_LINK_OPERATORS: ''}); children.push(disabled.child);
    const peerRepeat = await request(server.port, '/api/linking/case-links', {...caseInput, expectedLinkVersion: link.version, confirmed: true}, peerToken);
    assert.equal(peerRepeat.status, 200); assert.equal(peerRepeat.json.data.id, link.id); assert.equal(peerRepeat.json.data.createdBy, op.id);
    const peerUndo = await request(server.port, `/api/linking/identity-links/${identity.id}/unlink`, {expectedVersion: identity.version, confirmed: true}, peerToken);
    assert.equal(peerUndo.status, 200); assert.equal(peerUndo.json.data.revokedBy, peer.id);
    const restoredIdentity = await request(server.port, '/api/linking/identity-links', {...identityInput, expectedLinkVersion: peerUndo.json.data.version, confirmed: true}, token);
    assert.equal(restoredIdentity.status, 200); identity = restoredIdentity.json.data;
    results.push('Two authorized HTTP operators reuse one link; undo/relink audit actors come from server credentials');
    await unchanged(async () => {
      assert.equal((await request(server.port, '/api/linking/identity-links', {...identityInput, confirmed: true}, token)).status, 409);
      assert.equal((await request(server.port, '/api/linking/case-links', {...caseInput, confirmed: true}, token)).status, 409);
      for (const [path, body, expectedId] of [
        ['/api/linking/identity-links', {...identityInput, expectedLinkVersion: identity.version}, identity.id],
        ['/api/linking/case-links', {...caseInput, expectedLinkVersion: link.version}, link.id],
      ] as const) {
        const response = await request(server.port, path, {...body, confirmed: true, actor: 'forged-body-actor'}, token);
        assert.equal(response.status, 200);
        assert.equal(response.json.data.id, expectedId);
        assert.equal(response.json.data.createdBy, op.id);
      }
    });
    const httpProposal = await request(server.port, `/api/linking/case-links/${link.id}/propose`, {confirmed: true, expectedVersion: link.version}, token);
    assert.equal(httpProposal.status, 200);
    assert.deepEqual(httpProposal.json.data.reviewItems.map((item: {id: string}) => item.id).sort(), proposal.reviewItems.map(item => item.id).sort());
    assert.deepEqual(await snapshot(['cases']), beforeProposal);
    const paths: Array<[string, Record<string, unknown>]> = [
      ['/api/linking/identity-links', {...identityInput, expectedLinkVersion: identity.version, confirmed: true}],
      ['/api/linking/case-links', {...caseInput, expectedLinkVersion: link.version, confirmed: true}],
      [`/api/linking/identity-links/${identity.id}/unlink`, {confirmed: true, expectedVersion: identity.version}],
      [`/api/linking/case-links/${link.id}/unlink`, {confirmed: true, expectedVersion: link.version}],
      [`/api/linking/case-links/${link.id}/propose`, {confirmed: true, expectedVersion: link.version}],
      [`/api/linking/reviews/${pending.id}/resolve`, {action: 'apply', expectedLinkVersion: link.version}],
      [`/api/reviews/${pending.id}/resolve`, {action: 'apply', expectedLinkVersion: link.version}],
    ];
    await unchanged(async () => {
      for (const [path, body] of paths) {
        assert.equal((await request(server.port, path, body)).status, 401, path);
        assert.equal((await request(server.port, path, body, `invalid-${randomUUID()}`)).status, 401, path);
        assert.equal((await request(disabled.port, path, body, token)).status, 503, path);
        assert.equal((await request(server.port, path, {...body, actor: op.id, operator: op, operatorId: op.id}, restrictedToken)).status, 403, path);
      }
      for (const [path, body] of paths.filter(([path]) => !path.includes('/reviews/'))) {
        for (const confirmed of [undefined, false, 'true']) assert.equal((await request(server.port, path, {...body, confirmed}, token)).status, 400);
      }
      assert.equal((await request(server.port, `/api/linking/reviews/${pending.id}/resolve`, {action: 'invalid'}, token)).status, 400);
      for (const path of [`/api/linking/reviews/${pending.id}/resolve`, `/api/reviews/${pending.id}/resolve`]) {
        assert.equal((await request(server.port, path, {action: 'apply'}, token)).status, 400, 'Linked resolve requires an observed version');
      }
    });
    assert.equal((await request(server.port, '/api/linking/context')).status, 401);
    assert.equal((await request(disabled.port, '/api/linking/context', undefined, token)).status, 503);
    assert.equal((await request(server.port, '/api/linking/context', undefined, `invalid-${randomUUID()}`)).status, 401);
    const emptyContext = await request(server.port, '/api/linking/context', undefined, restrictedToken);
    assert.equal(emptyContext.status, 200);
    for (const key of ['customers', 'cases', 'messages', 'identityLinks', 'caseLinks', 'history', 'reviews']) assert.deepEqual(emptyContext.json.data[key], []);
    const limited = {...op, customerIds: [sourceCase.customerId], caseIds: [source.case_id], messageIds: []};
    const context = await links.getCrossPlatformLinkContext(limited);
    assert.deepEqual(context.customers.map(item => item.id), limited.customerIds);
    assert.deepEqual(context.cases.map(item => item.id), limited.caseIds);
    assert(context.messages.every(item => item.caseId === source.case_id));
    assert.deepEqual(context.identityLinks, []); assert.deepEqual(context.caseLinks, []);
    assert.deepEqual(context.history, []); assert.deepEqual(context.reviews, []);
    const sourceDetail = await request(server.port, `/api/cases/${source.case_id}/details`);
    assert.equal(sourceDetail.status, 200);
    assert.equal(sourceDetail.json.data.aiExtractions.length, originalSourceDetail.aiExtractions.length, 'Target analyses must not inflate source CaseDetail extraction count');
    assert.deepEqual(sourceDetail.json.data.aiExtractions, originalSourceDetail.aiExtractions);
    const originReview = await request(server.port, `/api/messages/${source.id}/review`);
    assert.equal(originReview.status, 200);
    assert(originReview.json.data.items.every((item: {contextLinkId?: string; caseId: string}) => !item.contextLinkId && item.caseId === source.case_id));
    assert(!originReview.json.data.items.some((item: {id: string}) => proposal.reviewItems.some(linked => linked.id === item.id)));
    const targetDetail = await request(server.port, `/api/cases/${gmail.case.id}/details`);
    assert.equal(targetDetail.status, 200);
    assert(!targetDetail.json.data.messages.some((item: {id: string}) => item.id === source.id), 'Additive evidence belongs in the linking panel, not the original message lifecycle');
    const fullContext = await request(server.port, '/api/linking/context', undefined, token);
    assert.equal(fullContext.status, 200);
    assert(fullContext.json.data.reviews.some((item: {id: string; caseId: string}) => item.id === pending.id && item.caseId === gmail.case.id));
    results.push('Actual isolated HTTP servers: 401/503/403 matrix including legacy resolve, confirmation 400, forged actors and scoped context/detail');

    const applied = await request(server.port, `/api/linking/reviews/${quote.id}/resolve`, {action: 'apply', expectedLinkVersion: link.version, actor: 'forged-body-actor'}, token);
    assert.equal(applied.status, 200);
    assert.deepEqual(Object.keys(applied.json.data).sort(), ['history', 'item']);
    assert.equal(applied.json.data.item.status, 'applied');
    assert.equal(applied.json.data.history.actor, op.id);
    assert.equal(applied.json.data.history.finalValue, quote.suggestedValue);
    const kept = await request(server.port, `/api/reviews/${deliverables.id}/resolve`, {action: 'keep', expectedLinkVersion: link.version, actor: 'forged-body-actor'}, token);
    assert.equal(kept.status, 200);
    assert.equal(kept.json.data.item.status, 'kept');
    assert.equal(kept.json.data.history.actor, op.id);
    assert.deepEqual(kept.json.data.history.finalValue, deliverables.existingValue);
    assert.equal((await cases.findCaseById(gmail.case.id))?.deliverablesSource, 'user_confirmed');
    const beforeRevoke = await snapshot(['cases']);
    const revokeResponse = await request(server.port, `/api/linking/case-links/${link.id}/unlink`,
      {confirmed: true, expectedVersion: link.version, actor: 'forged-body-actor'}, token);
    assert.equal(revokeResponse.status, 200);
    const revoked = revokeResponse.json.data;
    assert.equal(revoked.active, false);
    assert.equal(revoked.revokedBy, op.id);
    assert.equal(revoked.version, link.version + 1);
    assert.deepEqual(await snapshot(['cases']), beforeRevoke);
    const disabledReviews = await reviews.findReviewItemsByMessageId(source.id);
    assert(disabledReviews.find(item => item.id === pending.id)?.isStale);
    await unchanged(async () => {
      assert.equal((await request(server.port, '/api/linking/case-links', {...caseInput, confirmed: true}, token)).status, 409);
      const inactiveLink = (await db.query('SELECT active, version FROM case_message_links WHERE id=$1', [link.id])).rows[0];
      assert.deepEqual(inactiveLink, {active: false, version: revoked.version});
      await assert.rejects(() => service.resolveLinkedReview(op, pending.id, 'apply', undefined, link.version), status(409));
      await assert.rejects(() => reviews.resolveReviewItem(pending.id, 'apply'), error => error instanceof reviews.ReviewConflictError);
      for (const path of [`/api/linking/reviews/${pending.id}/resolve`, `/api/reviews/${pending.id}/resolve`]) {
        assert.equal((await request(server.port, path, {action: 'apply', expectedLinkVersion: link.version}, token)).status, 409);
      }
    });
    const loadedReviewVersion = link.version;
    link = await links.linkMessageToCase(op, {...caseInput, expectedLinkVersion: revoked.version});
    assert.equal(link.id, revoked.id); assert.equal(link.version, revoked.version + 1);
    const restoredReviews = await reviews.findReviewItemsByMessageId(source.id);
    assert.equal(restoredReviews.find(item => item.id === pending.id)?.isStale, false);
    assert.equal(restoredReviews.find(item => item.id === quote.id)?.status, 'applied');
    assert.equal(restoredReviews.find(item => item.id === deliverables.id)?.status, 'kept');
    await unchanged(async () => {
      await assert.rejects(() => service.resolveLinkedReview(op, quote.id, 'apply', undefined, link.version), error => error instanceof reviews.ReviewConflictError);
      await assert.rejects(() => service.resolveLinkedReview(restricted, pending.id, 'apply', undefined, link.version), status(403));
      await assert.rejects(() => service.resolveLinkedReview(op, pending.id, 'apply', undefined, loadedReviewVersion), status(409));
    });
    const edited = await service.resolveLinkedReview(op, pending.id, 'edit', pending.field === 'quoteAmount' ? 42000 : 'Synthetic operator edit', link.version);
    assert(edited); assert.equal(edited.item.status, 'edited'); assert.equal(edited.history.actor, op.id);
    const terminalBefore = await snapshot(['ai_review_items', 'ai_review_history']);
    const decidedCases = await snapshot(['cases']);
    const terminalRevoked = await links.unlinkCrossPlatformLink(op, 'case', link.id, link.version);
    link = await links.linkMessageToCase(op, {...caseInput, expectedLinkVersion: terminalRevoked.version});
    await links.linkCustomerIdentity(op, {...identityInput, expectedLinkVersion: identity.version});
    await service.proposeLinkedMessage(op, link.id, link.version);
    assert.deepEqual(await snapshot(['cases']), decidedCases, 'Relink and repropose must preserve manual and reviewed fields');
    const terminalAfter = await snapshot(['ai_review_items', 'ai_review_history']);
    for (const reviewId of [quote.id, deliverables.id, pending.id]) {
      assert.deepEqual(terminalAfter.ai_review_items.find(item => item.id === reviewId), terminalBefore.ai_review_items.find(item => item.id === reviewId));
    }
    assert.deepEqual(terminalAfter.ai_review_history, terminalBefore.ai_review_history);
    assert.deepEqual(await snapshot(['customers', 'messages', 'platform_connections']), origins);
    results.push('Original item/history decision contract, operator actor, apply/keep/edit, revoked pending-review guards and pending-only relink without terminal reopening');

    const finalOriginReview = await request(server.port, `/api/messages/${source.id}/review`);
    assert.equal(finalOriginReview.status, 200);
    assert(finalOriginReview.json.data.items.every((item: {contextLinkId?: string; caseId: string}) => !item.contextLinkId && item.caseId === source.case_id));
    assert(finalOriginReview.json.data.history.every((item: {caseId: string}) => item.caseId === source.case_id));
    const finalSourceDetail = await request(server.port, `/api/cases/${source.case_id}/details`);
    assert.equal(finalSourceDetail.status, 200);
    assert.equal(finalSourceDetail.json.data.aiExtractions.length, originalSourceDetail.aiExtractions.length);
    assert.deepEqual(finalSourceDetail.json.data.aiExtractions, originalSourceDetail.aiExtractions);

    // Keep rebase fixtures last and independent of the original fixture snapshots.
    const originalFixtureState = await snapshot();
    for (const action of ['apply', 'keep'] as const) {
      const evidence = await importMessage({platform: 'Gmail', senderId: `${runId}-rebase-${action}-source@example.test`,
        senderName: `Synthetic rebase ${action} source`, threadId: `${runId}-rebase-${action}-source`, text: business.replace('30000', '20000')});
      const target = await importMessage({platform: 'LINE', senderId: `${runId}-rebase-${action}-target`,
        senderName: `Synthetic rebase ${action} target`, threadId: `${runId}-rebase-${action}-target`, text: business.replace('30000', '10000')});
      assert.equal(evidence.case.quoteAmount, 20000);
      assert.equal(target.case.quoteAmount, 10000);
      await cases.updateCaseFields(target.case.id, {deliverables: [{name: 'Synthetic terminal baseline', quantity: 7, unit: 'item'}]});
      const rebaseOp: LinkingOperator = {id: `synthetic-rebase-${action}`, customerIds: [evidence.case.customerId, target.case.customerId],
        caseIds: [evidence.case.id, target.case.id], messageIds: []};
      const input = {messageId: evidence.message.id, targetCaseId: target.case.id, expectedSourceCaseId: evidence.case.id};
      let rebaseLink = await links.linkMessageToCase(rebaseOp, input);
      assert.equal(rebaseLink.version, 1);
      const first = await service.proposeLinkedMessage(rebaseOp, rebaseLink.id, rebaseLink.version);
      const quoteReview = first.reviewItems.find(item => item.field === 'quoteAmount');
      const terminalReview = first.reviewItems.find(item => item.field === 'deliverables');
      assert(quoteReview && terminalReview);
      assert.equal(quoteReview.existingValue, 10000);
      assert.equal(quoteReview.suggestedValue, 20000);
      const loadedVersion = rebaseLink.version;
      const undone = await links.unlinkCrossPlatformLink(rebaseOp, 'case', rebaseLink.id, rebaseLink.version);
      rebaseLink = await links.linkMessageToCase(rebaseOp, {...input, expectedLinkVersion: undone.version});
      assert.equal(rebaseLink.version, 3);
      assert.equal((await cases.findCaseById(target.case.id))?.quoteAmount, 10000, 'Unlink/relink leaves the loaded review baseline unchanged');
      const rebaseServer = await start({...environment, CROSS_PLATFORM_LINK_OPERATORS: JSON.stringify([{...rebaseOp, token}])});
      children.push(rebaseServer.child);
      await unchanged(async () => {
        await assert.rejects(() => service.resolveLinkedReview(rebaseOp, quoteReview.id, action, undefined, loadedVersion), status(409));
        for (const prefix of ['/api/linking/reviews', '/api/reviews']) {
          assert.equal((await request(rebaseServer.port, `${prefix}/${quoteReview.id}/resolve`, {action, expectedLinkVersion: loadedVersion}, token)).status, 409);
        }
      });
      const freshDecision = await request(rebaseServer.port, `/api/linking/reviews/${terminalReview.id}/resolve`,
        {action: 'keep', expectedLinkVersion: rebaseLink.version}, token);
      assert.equal(freshDecision.status, 200, 'Fresh v3 confirmation can resolve the unchanged baseline');
      const terminalRow = (await db.query('SELECT * FROM ai_review_items WHERE id=$1', [terminalReview.id])).rows[0];
      const creatingRow = (await db.query('SELECT * FROM ai_review_items WHERE id=$1', [quoteReview.id])).rows[0];
      assert(creatingRow.dedup_key);
      await cases.updateCaseFields(target.case.id, {quoteAmount: 15000,
        deliverables: [{name: 'Synthetic changed terminal baseline', quantity: 9, unit: 'item'}]});
      const manuallyEditedCases = await snapshot(['cases']);
      const oldVersion = rebaseLink.version;
      const rebasedProposal = await service.proposeLinkedMessage(rebaseOp, rebaseLink.id, oldVersion);
      rebaseLink = (await links.getCrossPlatformLinkContext(rebaseOp)).caseLinks.find(item => item.id === rebaseLink.id)!;
      assert(rebaseLink);
      assert.equal(rebaseLink.version, oldVersion + 1);
      assert.deepEqual(await snapshot(['cases']), manuallyEditedCases, 'Explicit reproposal rebases only review metadata, not manual fields');
      const rebasedRow = (await db.query('SELECT * FROM ai_review_items WHERE id=$1', [quoteReview.id])).rows[0];
      assert.equal(rebasedRow.existing_value, 15000);
      assert.equal(rebasedRow.suggested_value, 20000);
      assert.equal(rebasedRow.dedup_key, creatingRow.dedup_key);
      assert.equal(rebasedRow.extraction_id, creatingRow.extraction_id);
      assert.equal(rebasedRow.status, 'pending');
      assert.equal((await db.query('SELECT count(*)::int AS n FROM ai_review_items WHERE case_id=$1 AND message_id=$2 AND field=$3',
        [target.case.id, evidence.message.id, 'quoteAmount'])).rows[0].n, 1);
      assert.deepEqual(rebasedProposal.reviewItems.map(item => item.id).sort(), first.reviewItems.map(item => item.id).sort());
      assert.deepEqual((await db.query('SELECT * FROM ai_review_items WHERE id=$1', [terminalReview.id])).rows[0], terminalRow, 'Terminal reviews must never rebase');
      const archived = (await db.query("SELECT * FROM cross_platform_link_history WHERE case_link_id=$1 AND action='proposed' AND version=$2",
        [rebaseLink.id, rebaseLink.version])).rows;
      assert.equal(archived.length, 1);
      assert.equal(archived[0].actor, rebaseOp.id);
      assert.deepEqual(archived[0].details, {extractionId: rebasedProposal.extractionId, rebased: [{reviewId: quoteReview.id,
        previousBaseline: 10000, baseline: 15000, suggestedValue: 20000, creatingExtractionId: creatingRow.extraction_id}]});
      await unchanged(async () => {
        await assert.rejects(() => service.resolveLinkedReview(rebaseOp, quoteReview.id, action, undefined, oldVersion), status(409));
        await assert.rejects(() => service.proposeLinkedMessage(rebaseOp, rebaseLink.id, oldVersion), status(409));
        for (const prefix of ['/api/linking/reviews', '/api/reviews']) {
          assert.equal((await request(rebaseServer.port, `${prefix}/${quoteReview.id}/resolve`, {action, expectedLinkVersion: oldVersion}, token)).status, 409);
        }
      });
      const resolved = await request(rebaseServer.port, `/api/reviews/${quoteReview.id}/resolve`, {action, expectedLinkVersion: rebaseLink.version}, token);
      assert.equal(resolved.status, 200);
      assert.equal(resolved.json.data.item.id, quoteReview.id);
      assert.equal(resolved.json.data.item.status, action === 'apply' ? 'applied' : 'kept');
      assert.equal(resolved.json.data.history.previousValue, 15000);
      assert.equal(resolved.json.data.history.finalValue, action === 'apply' ? 20000 : 15000);
      assert.equal(resolved.json.data.history.actor, rebaseOp.id);
      assert.equal((await cases.findCaseById(target.case.id))?.quoteAmount, action === 'apply' ? 20000 : 15000);
      const resolvedRow = (await db.query('SELECT * FROM ai_review_items WHERE id=$1', [quoteReview.id])).rows[0];
      await cases.updateCaseFields(target.case.id, {quoteAmount: 17500});
      await service.proposeLinkedMessage(rebaseOp, rebaseLink.id, rebaseLink.version);
      assert.deepEqual((await db.query('SELECT * FROM ai_review_items WHERE id=$1', [quoteReview.id])).rows[0], resolvedRow);
      assert.equal((await links.getCrossPlatformLinkContext(rebaseOp)).caseLinks[0].version, rebaseLink.version, 'Terminal-only differences do not increment the link version');
      await stop(rebaseServer.child);
    }
    const afterRebaseFixtures = await snapshot();
    for (const table of tables) {
      const originalIds = new Set(originalFixtureState[table].map(row => row.id));
      assert.deepEqual(afterRebaseFixtures[table].filter(row => originalIds.has(row.id)), originalFixtureState[table], 'Separate rebase fixtures must not affect original fixtures');
    }
    results.push('Loaded v1 reviews reject after v3 relink despite unchanged values; explicit 10000-to-20000 proposal rebases manual 15000 baseline with stable review/dedup, version increment and exact audit archive; fresh apply/keep succeeds and terminals never rebase');

    const unassignedBefore = (await db.query('SELECT * FROM messages WHERE id=$1', [unassigned.id])).rows[0];
    const unassignedIdentity = await links.linkCustomerIdentity(op, {sourceMessageId: unassigned.id, targetCustomerId: sourceCase.customerId, expectedSourceCaseId: null});
    const unassignedCase = await links.linkMessageToCase(op, {messageId: unassigned.id, targetCaseId: source.case_id, expectedSourceCaseId: null});
    assert.equal(unassignedIdentity.originalCustomerId, null);
    assert.equal(unassignedCase.originalCaseId, null);
    assert.deepEqual((await db.query('SELECT * FROM messages WHERE id=$1', [unassigned.id])).rows[0], unassignedBefore);
    await links.unlinkCrossPlatformLink(op, 'identity', unassignedIdentity.id, unassignedIdentity.version);
    await links.unlinkCrossPlatformLink(op, 'case', unassignedCase.id, unassignedCase.version);
    assert.deepEqual((await db.query('SELECT * FROM messages WHERE id=$1', [unassigned.id])).rows[0], unassignedBefore);
    results.push('Explicitly granted unassigned Gmail identity/message can link and undo without inventing an original Customer/Case');

    await db.query(`INSERT INTO messages(id,platform,sender_id,sender_name,text,timestamp,thread_id,case_id)
      SELECT $1||'-filler-'||n::text,'Gmail','synthetic-filler','Synthetic filler','Hello',now(),$1||'-filler-thread',$2 FROM generate_series(1,501) AS n`, [runId, source.case_id]);
    const retained = await links.getCrossPlatformLinkContext(op);
    assert(retained.caseLinks.some((item) => item.id === link.id));
    assert(retained.messages.some((item) => item.id === source.id), 'Historical linked source remains available beyond the latest candidate window');
    results.push('Active and historical links retain authorized source visibility beyond the latest 500 candidate messages');
    // Replay only 007, never earlier migrations that can backfill or rewrite data.
    const beforeReplay = await snapshot();
    const migration = await readFile(new URL('../../../../database/migrations/007_cross_platform_links.sql', import.meta.url), 'utf8');
    await db.query(migration);
    assert.deepEqual(await snapshot(), beforeReplay);
    results.push('Migration 007 replay preserves populated origins, links, extraction provenance and pending/terminal review history');
    console.log(JSON.stringify({ok: true, runId, database, coverage: results, migrationUpgrade: 'Parent must supply fresh fully migrated database; only 007 replay tested',
      network: 'Outbound fetch/HTTP blocked in harness and actual server children; no provider credentials inherited'}, null, 2));
  } finally {
    try {await Promise.all(children.map(stop));}
    finally {
      await pool?.end();
      dotenv.config = originalConfig;
      globalThis.fetch = originalFetch;
      Object.assign(http, originalHttp); Object.assign(https, originalHttps); syncBuiltinESMExports();
      for (const key of Object.keys(process.env)) delete process.env[key];
      Object.assign(process.env, saved);
    }
  }
}

main().catch(error => {console.error(error); process.exitCode = 1;});
