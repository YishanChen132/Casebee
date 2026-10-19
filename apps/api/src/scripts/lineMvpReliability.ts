import assert from 'node:assert/strict';
import {createHmac, randomUUID} from 'node:crypto';
import type {LineConfig} from '../services/lineService.js';

const config: LineConfig = {channelId: 'test-line-channel', channelSecret: 'synthetic-line-reliability-secret', accessToken: ''};
const runId = `line-${Date.now()}-${randomUUID()}`;
const id = (label: string) => `${runId}-${label}`;
const results: {name: string; ok: boolean; error?: string}[] = [];
const business = '\u60a8\u597d\uff0c\u6211\u5011\u60f3\u9080\u8acb\u60a8\u88fd\u4f5c 3 \u652f\u54c1\u724c\u77ed\u5f71\u97f3\u3002\u9810\u7b97\uff1aNT$ 30,000\u3002\u521d\u7a3f\u8acb\u65bc 2026 \u5e74 11 \u6708 15 \u65e5\u524d\u63d0\u4ea4\uff0c\u9810\u8a08 2026 \u5e74 11 \u6708 25 \u65e5\u767c\u5e03\u3002\u8acb\u65bc 2026 \u5e74 10 \u6708 20 \u65e5\u524d\u56de\u8986\u5408\u4f5c\u610f\u9858\u3002';
const initial = '\u9700\u8981 3 \u652f\u54c1\u724c\u77ed\u5f71\u97f3\uff0c\u9810\u7b97 30000\u3002';
const changed = '\u6539\u6210 5 \u652f\u54c1\u724c\u77ed\u5f71\u97f3\u3002';

function event(label: string, text = business, type: 'user' | 'group' | 'room' = 'user', conversation = id(label), sender = id(`U-${label}`)) {
  return {type: 'message', webhookEventId: id(`E-${label}`), timestamp: Date.parse('2026-10-18T12:00:00Z'),
    source: {type, userId: sender, ...(type === 'group' ? {groupId: conversation} : type === 'room' ? {roomId: conversation} : {})},
    message: {id: id(`M-${label}`), type: 'text', text}, deliveryContext: {isRedelivery: false}};
}
type Event = ReturnType<typeof event>;
const body = (events: unknown[]) => Buffer.from(JSON.stringify({destination: config.channelId, events}));
const sign = (raw: Buffer) => createHmac('sha256', config.channelSecret).update(raw).digest('base64');

async function main() {
  // Validate the caller's environment before importing anything that can load .env.
  assert.equal(process.env.CASEBEE_TEST_MODE, 'true', 'Requires CASEBEE_TEST_MODE=true; no writes performed');
  const database = process.env.CASEBEE_TEST_DATABASE_ID;
  assert(database && /^casebee_line_test_[A-Za-z0-9_]+$/.test(database), 'Requires an isolated CASEBEE_TEST_DATABASE_ID with prefix casebee_line_test_');
  assert(process.env.DATABASE_URL, 'Requires an explicitly supplied DATABASE_URL');
  const url = new URL(process.env.DATABASE_URL);
  assert(['postgres:', 'postgresql:'].includes(url.protocol), 'Requires a PostgreSQL DATABASE_URL');
  assert.equal(decodeURIComponent(url.pathname.slice(1)), database, 'DATABASE_URL must match CASEBEE_TEST_DATABASE_ID');
  process.env.AI_PROVIDER = 'rule';
  process.env.LINE_WORKER_ENABLED = 'false';
  process.env.GMAIL_AUTO_POLL_ENABLED = 'false';
  const {pool} = await import('../db/pool.js');
  const originalFetch = globalThis.fetch;
  const originalEnv = Object.fromEntries(['LINE_CHANNEL_ID', 'LINE_CHANNEL_SECRET', 'LINE_CHANNEL_ACCESS_TOKEN'].map(key => [key, process.env[key]]));
  let networkCalls = 0;
  globalThis.fetch = async () => {networkCalls++; throw new Error('External network disabled in LINE reliability harness');};
  try {
    assert.equal((await pool.query('SELECT current_database() AS name')).rows[0].name, database, 'Connected database must match before any writes');
    // Parent owns migrations and disposal of this isolated database.
    await pool.query('SELECT connection_id, external_message_id, next_attempt_at FROM line_webhook_events LIMIT 0');
    await pool.query('SELECT connection_id, external_event_id, conversation_type, external_conversation_id FROM messages LIMIT 0');
    await pool.query('SELECT connection_id, external_sender_id FROM customers LIMIT 0');
    await pool.query('SELECT event_source, review_reason, review_item_ids FROM ai_extractions LIMIT 0');
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM platform_connections WHERE platform='LINE'")).rows[0].n, 0, 'Requires a fresh isolated LINE fixture database');
    const line = await import('../services/lineService.js');
    const {findCaseById, updateCaseFields} = await import('../repositories/casesRepository.js');
    const {findReviewItemsByMessageId, resolveReviewItem} = await import('../repositories/aiReviewRepository.js');
    const {reanalyzeMessage} = await import('../services/messageReanalysisService.js');
    const {importMessage} = await import('../services/messageImportService.js');
    let connectionId = '';

    async function test(name: string, work: () => Promise<void>) {
      try {await work(); results.push({name, ok: true});}
      catch (error) {results.push({name, ok: false, error: error instanceof Error ? error.stack ?? error.message : String(error)});}
    }
    async function accept(events: unknown[]) {
      const raw = body(events);
      const receipt = await line.acceptLineWebhook(raw, sign(raw), config);
      connectionId = receipt.connectionId;
      assert.equal(receipt.receivedCount, events.length);
      assert.equal(receipt.acceptedCount + receipt.duplicateCount, events.length);
      return receipt;
    }
    async function row(e: Event) {
      const found = await pool.query('SELECT * FROM line_webhook_events WHERE connection_id=$1 AND external_event_id=$2', [connectionId, e.webhookEventId]);
      assert.equal(found.rows.length, 1);
      return found.rows[0];
    }
    async function message(e: Event) {
      const found = await pool.query('SELECT * FROM messages WHERE connection_id=$1 AND external_message_id=$2', [connectionId, e.message.id]);
      assert.equal(found.rows.length, 1, 'Exactly one core message per external message');
      const m = found.rows[0];
      assert.equal(m.external_event_id, e.webhookEventId);
      assert.equal(m.conversation_type, e.source.type);
      assert.equal(m.external_conversation_id, 'groupId' in e.source ? e.source.groupId : 'roomId' in e.source ? e.source.roomId : e.source.userId);
      assert.equal(m.sender_id, e.source.userId);
      assert.equal((await row(e)).message_id, m.id);
      return m;
    }
    async function drain() {
      for (let attempt = 0; attempt < 40; attempt++) {
        const pending = await pool.query("SELECT count(*)::int AS n FROM line_webhook_events WHERE connection_id=$1 AND status IN ('received','failed')", [connectionId]);
        if (!pending.rows[0].n) return;
        const batch = await line.processPendingLineEvents(config, 100);
        assert(!batch.some(result => result.status === 'failed'), 'Worker failed unexpectedly');
      }
      assert.fail('Inbox did not drain within bounded worker passes');
    }
    async function ingest(e: Event) {await accept([e]); await drain(); return message(e);}
    async function counts() {
      const tables = ['messages', 'cases', 'customers', 'ai_extractions', 'ai_review_items', 'ai_review_history', 'alerts'];
      return Promise.all(tables.map(async table => ({table, count: (await pool.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n})));
    }
    const statusCode = (code: number) => (error: unknown) => Boolean(error && typeof error === 'object' && 'statusCode' in error && error.statusCode === code);

    await test('Signatures use exact body bytes; invalid/missing credentials cannot persist', async () => {
      const raw = body([event('signature')]);
      assert(line.verifyLineSignature(raw, sign(raw), config.channelSecret));
      assert(!line.verifyLineSignature(Buffer.concat([raw, Buffer.from('\n')]), sign(raw), config.channelSecret));
      assert(!line.verifyLineSignature(raw, sign(raw), ''));
      assert(!line.verifyLineSignature(raw, undefined, config.channelSecret));
      assert(!line.verifyLineSignature(raw, 'bad', config.channelSecret));
      const before = await counts();
      const inboxBefore = (await pool.query('SELECT count(*)::int AS n FROM line_webhook_events')).rows[0].n;
      await assert.rejects(() => line.acceptLineWebhook(raw, undefined, config), statusCode(401));
      await assert.rejects(() => line.acceptLineWebhook(raw, 'invalid', config), statusCode(401));
      await assert.rejects(() => line.acceptLineWebhook(Buffer.concat([raw, Buffer.from(' ')]), sign(raw), config), statusCode(401));
      await assert.rejects(() => line.acceptLineWebhook(raw, sign(raw), {...config, channelSecret: ''}), statusCode(503));
      await assert.rejects(() => line.acceptLineWebhook(raw, sign(raw), {...config, channelId: ''}), statusCode(503));
      for (const invalid of [Buffer.from('{'), Buffer.from('{"events":{}}'), body(Array(101).fill(null))]) {
        await assert.rejects(() => line.acceptLineWebhook(invalid, sign(invalid), config), statusCode(400));
      }
      assert.deepEqual(await counts(), before);
      assert.equal((await pool.query('SELECT count(*)::int AS n FROM line_webhook_events')).rows[0].n, inboxBefore);
    });

    await test('Durable receipt precedes processing; R02 business extraction uses real core services', async () => {
      const e = event('business');
      assert.equal((await accept([e])).acceptedCount, 1);
      const durable = await row(e);
      assert.equal(durable.status, 'received');
      assert.equal(durable.message_id, null);
      assert.equal((await pool.query('SELECT count(*)::int AS n FROM messages WHERE connection_id=$1', [connectionId])).rows[0].n, 0);
      await drain();
      const m = await message(e);
      assert.equal(m.sender_name, e.source.userId, 'No-token profile fallback is sender ID');
      const c = await findCaseById(m.case_id);
      assert(c);
      assert.equal(c.quoteAmount, 30000);
      assert.equal(c.deliverables?.[0].quantity, 3);
      assert(c.projectItem?.includes('\u77ed\u5f71\u97f3'));
      assert.match(c.submissionDeadline ?? '', /11[\/-]15/);
      assert.match(c.publishDeadline ?? '', /11[\/-]25/);
      assert.equal(c.nextAction, '\u56de\u8986\u5408\u4f5c\u610f\u9858');
      assert.equal((await pool.query('SELECT count(*)::int AS n FROM ai_extractions WHERE message_id=$1', [m.id])).rows[0].n, 1);
    });

    await test('Duplicates, reordered batches, redelivery, event ID and message ID deduplicate', async () => {
      const a = event('dedup-a'), b = event('dedup-b');
      assert.equal((await accept([a, b])).acceptedCount, 2);
      assert.equal((await accept([b, a, a])).duplicateCount, 3);
      assert.equal((await accept([{...a, deliveryContext: {isRedelivery: true}}])).duplicateCount, 1);
      assert.equal((await accept([{...a, message: {...a.message, id: id('other-message')}}])).duplicateCount, 1);
      assert.equal((await accept([{...a, webhookEventId: id('other-event')}])).duplicateCount, 1);
      await drain();
      await message(a); await message(b);
      for (const e of [a, b]) assert.equal((await row(e)).attempts, 1);
    });

    await test('Single-account configuration cannot silently rebind a different channel', async () => {
      const raw = body([event('other-channel')]);
      const before = await counts();
      await assert.rejects(() => line.acceptLineWebhook(raw, sign(raw), {...config, channelId: 'different-channel'}), /LINE_CONNECTION_MISMATCH/);
      assert.deepEqual(await counts(), before);
      assert.equal((await pool.query("SELECT count(*)::int AS n FROM platform_connections WHERE platform='LINE'")).rows[0].n, 1);
    });

    await test('Concurrent intake and workers preserve exactly-once import and conversation ordering', async () => {
      const first = event('parallel-first', initial, 'group', id('parallel-group'));
      const second = event('parallel-second', changed, 'group', id('parallel-group'));
      const receipts = await Promise.all(Array.from({length: 8}, () => accept([first, second])));
      assert.equal(receipts.reduce((sum, r) => sum + r.acceptedCount, 0), 2);
      assert.equal(await line.processLineEvent(String((await row(second)).id), config), 'blocked');
      await Promise.all(Array.from({length: 8}, async () => line.processLineEvent(String((await row(first)).id), config)));
      await Promise.all(Array.from({length: 8}, () => line.processPendingLineEvents(config, 100)));
      await drain();
      const a = await message(first), b = await message(second);
      assert.equal(a.case_id, b.case_id);
      assert.equal(a.thread_id, b.thread_id);
      for (const e of [first, second]) {
        assert.equal((await row(e)).attempts, 1);
        const m = await message(e);
        assert.equal((await pool.query('SELECT count(*)::int AS n FROM ai_extractions WHERE message_id=$1', [m.id])).rows[0].n, 1);
      }
      const reviews = await findReviewItemsByMessageId(b.id);
      assert.equal(reviews.filter(r => r.field === 'deliverables').length, 1);
    });

    await test('Unsupported and malformed events do not poison a mixed batch', async () => {
      const valid = event('mixed-valid');
      const invalid: unknown[] = [null, {type: 'follow', webhookEventId: id('follow')},
        {...event('image'), message: {id: id('image-message'), type: 'image'}},
        {...event('no-sender'), source: {type: 'group', groupId: id('no-sender-group')}},
        {...event('empty'), message: {id: id('empty-message'), type: 'text', text: '   '}},
        {...event('bad-time'), timestamp: 'not-a-number'},
        {...event('bad-source'), source: {type: 'other', userId: id('bad-source-user')}},
        {...event('no-message-id'), message: {type: 'text', text: business}},
        {...event('nul-text'), message: {id: id('nul-text-message'), type: 'text', text: 'bad\u0000text'}},
        {...event('nul-type'), type: 'bad\u0000type'},
        {...event('out-of-range-time'), timestamp: -8000000000000000}];
      for (const input of invalid) assert(line.normalizeLineEvent(input).reason);
      assert.equal(line.normalizeLineEvent(valid).reason, null);
      assert.equal((await accept([...invalid, valid])).acceptedCount, invalid.length + 1);
      assert.equal((await accept([...invalid].reverse())).duplicateCount, invalid.length);
      for (const input of invalid) {
        const normalized = line.normalizeLineEvent(input);
        const found = (await pool.query('SELECT * FROM line_webhook_events WHERE connection_id=$1 AND external_event_id=$2', [connectionId, normalized.eventId])).rows[0];
        assert.equal(found.status, 'ignored'); assert.equal(found.message_id, null); assert.equal(found.attempts, 0);
      }
      await drain(); await message(valid);
      const deepValid = event('mixed-deep-valid');
      const deepBatch = Buffer.from(`{"events":[${'['.repeat(10000)}null${']'.repeat(10000)},${JSON.stringify(deepValid)}]}`);
      const receipt = await line.acceptLineWebhook(deepBatch, sign(deepBatch), config);
      assert.equal(receipt.acceptedCount, 2, 'A deep malformed event must not abort its valid sibling');
      await drain(); await message(deepValid);
    });

    await test('Same sender in different groups is isolated; group members share a thread; room/user scopes differ', async () => {
      const sender = id('scope-user');
      const a = event('scope-a', initial, 'group', id('scope-a'), sender);
      const b = event('scope-b', initial, 'group', id('scope-b'), sender);
      const c = event('scope-member', changed, 'group', id('scope-a'), id('scope-other-user'));
      const room = event('scope-room', initial, 'room', id('scope-a'), sender);
      const user = event('scope-dm', initial, 'user', sender, sender);
      const ma = await ingest(a), mb = await ingest(b), mc = await ingest(c), mr = await ingest(room), mu = await ingest(user);
      assert.equal(ma.thread_id, mc.thread_id); assert.equal(ma.case_id, mc.case_id);
      assert.equal(new Set([ma.thread_id, mb.thread_id, mr.thread_id, mu.thread_id]).size, 4);
      assert.equal(new Set([ma.case_id, mb.case_id, mr.case_id, mu.case_id]).size, 4);
      assert.equal((await findCaseById(mb.case_id))?.deliverables?.[0].quantity, 3);
      assert.equal((await pool.query('SELECT count(*)::int AS n FROM customers WHERE connection_id=$1 AND external_sender_id=$2', [connectionId, sender])).rows[0].n, 1);
    });

    await test('Identical profile names never merge different external senders; scoped profile endpoints are local stubs', async () => {
      const blockedFetch = globalThis.fetch;
      const paths: string[] = [];
      globalThis.fetch = async input => {paths.push(String(input)); return new Response(JSON.stringify({displayName: 'Same Display Name'}), {status: 200});};
      try {
        const profileConfig = {...config, accessToken: 'synthetic-profile-token'};
        for (const type of ['user', 'group', 'room']) assert.equal(await line.getLineDisplayName('U-profile', profileConfig, {type, conversationId: 'C-profile'}), 'Same Display Name');
        assert.deepEqual(paths, ['https://api.line.me/v2/bot/profile/U-profile', 'https://api.line.me/v2/bot/group/C-profile/member/U-profile', 'https://api.line.me/v2/bot/room/C-profile/member/U-profile']);
        const a = event('profile-a'), b = event('profile-b');
        await accept([a, b]);
        for (const e of [a, b]) assert.equal(await line.processLineEvent(String((await row(e)).id), profileConfig), 'processed');
        const ma = await message(a), mb = await message(b);
        assert.equal(ma.sender_name, mb.sender_name);
         const ca = await findCaseById(ma.case_id), cb = await findCaseById(mb.case_id);
         assert(ca && cb); assert.notEqual(ca.customerId, cb.customerId);
         const manual = await importMessage({platform: 'LINE', senderId: id('manual-user'), senderName: 'Same Display Name', text: business});
         assert.notEqual(manual.case.customerId, ca.customerId, 'Unscoped manual imports cannot adopt a live LINE identity by name');
         assert.notEqual(manual.case.customerId, cb.customerId);
      } finally {globalThis.fetch = blockedFetch;}
    });

    await test('Nonbusiness messages persist without cases, customers, or extractions', async () => {
      const before = await counts();
      const e = event('nonbusiness', 'Hello, how are you?');
      const m = await ingest(e);
      assert.equal(m.case_id, null);
      const after = await counts();
      for (const entry of before.filter(entry => entry.table !== 'messages')) assert.equal(after.find(a => a.table === entry.table)?.count, entry.count, entry.table);
    });

    await test('Explicit noncase notices do not update an existing conversation case', async () => {
      const group = id('noncase-existing-group');
      const original = await ingest(event('noncase-existing-business', initial, 'group', group));
      const before = await findCaseById(original.case_id);
      const notice = await ingest(event('noncase-existing-notice', 'newsletter unsubscribe', 'group', group));
      assert.equal(notice.case_id, null);
      assert.equal((await pool.query('SELECT count(*)::int AS n FROM ai_extractions WHERE message_id=$1', [notice.id])).rows[0].n, 0);
      assert.deepEqual(await findCaseById(original.case_id), before);
    });

    await test('Gmail and LINE cannot share cases or customers even with an identical thread string/name', async () => {
      const group = id('cross-platform-group');
      const original = await ingest(event('cross-platform-line', initial, 'group', group));
      const gmail = await importMessage({platform: 'Gmail', senderId: id('synthetic-gmail'), senderName: original.sender_name, threadId: original.thread_id, text: initial});
      assert.notEqual(gmail.case.id, original.case_id);
      assert.notEqual(gmail.case.customerId, (await findCaseById(original.case_id))?.customerId);
      const unscoped = await importMessage({platform: 'LINE', senderId: id('unscoped-user'), senderName: original.sender_name, threadId: original.thread_id, text: initial});
      assert.notEqual(unscoped.case.id, original.case_id, 'A legacy/manual source cannot adopt a scoped live conversation');
      const followup = await ingest(event('cross-platform-followup', changed, 'group', group));
      assert.equal(followup.case_id, original.case_id);
    });

    await test('LINE fixture follow-up through real core services preserves Review and confirmed values', async () => {
      const group = id('review-group');
      const a = await ingest(event('review-initial', initial, 'group', group));
      const b = await ingest(event('review-change', changed, 'group', group));
      assert.equal(a.case_id, b.case_id);
      assert.equal((await findCaseById(a.case_id))?.deliverables?.[0].quantity, 3);
      const review = (await findReviewItemsByMessageId(b.id)).find(r => r.field === 'deliverables');
      assert(review); assert.equal(review.status, 'pending'); assert(review.alertId);
      assert(await reanalyzeMessage(b.id));
      assert.deepEqual((await findReviewItemsByMessageId(b.id)).map(r => r.id), [review.id]);
      assert(await resolveReviewItem(review.id, 'apply'));
      for (let i = 0; i < 2; i++) assert(await reanalyzeMessage(b.id));
      const accepted = await findCaseById(a.case_id);
      assert.equal(accepted?.deliverables?.[0].quantity, 5);
      assert.equal(accepted?.deliverablesSource, 'user_confirmed');
      assert.equal((await findReviewItemsByMessageId(b.id))[0].status, 'applied');
      assert.equal((await pool.query('SELECT count(*)::int AS n FROM ai_review_history WHERE review_item_id=$1', [review.id])).rows[0].n, 1);
      assert((await pool.query('SELECT resolved_at FROM alerts WHERE id=$1', [review.alertId])).rows[0].resolved_at);
      const confirmed = [{name: '\u54c1\u724c\u77ed\u5f71\u97f3', quantity: 7, unit: '\u652f'}];
      assert(await updateCaseFields(a.case_id, {deliverables: confirmed}));
      assert(await reanalyzeMessage(a.id)); assert(await reanalyzeMessage(b.id));
      assert.deepEqual((await findCaseById(a.case_id))?.deliverables, confirmed);
      const fresh = await ingest(event('review-after-manual', changed, 'group', group));
      assert.equal(fresh.case_id, a.case_id);
      assert((await findReviewItemsByMessageId(fresh.id)).some(r => r.field === 'deliverables' && r.status === 'pending'));
      assert.deepEqual((await findCaseById(a.case_id))?.deliverables, confirmed);
    });

    await test('Final-update interruption rolls back all core writes; redelivery resets retry and imports exactly once', async () => {
      const e = event('interrupt'); e.message.id = 'Minterrupt';
      await accept([e]);
      const before = await counts();
      const functionName = `line_reliability_${randomUUID().replaceAll('-', '')}`;
      const triggerName = `${functionName}_trigger`;
      const sequenceName = `${functionName}_reached`;
      // Sequence increments survive rollback, proving the late failure was reached.
      await pool.query(`CREATE SEQUENCE ${sequenceName}`);
      try {
        await pool.query(`CREATE FUNCTION ${functionName}() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.status='processed' AND NEW.external_message_id='Minterrupt' THEN
            IF NOT EXISTS (SELECT 1 FROM messages m JOIN cases c ON c.id=m.case_id
              JOIN customers u ON u.id=c.customer_id JOIN ai_extractions x ON x.message_id=m.id
              WHERE m.id=NEW.message_id) THEN
              RAISE EXCEPTION 'core_writes_not_reached';
            END IF;
            PERFORM nextval('${sequenceName}');
            RAISE EXCEPTION 'synthetic_interrupt_secret_payload_do_not_persist';
          END IF;
          RETURN NEW;
        END $$`);
        await pool.query(`CREATE TRIGGER ${triggerName} BEFORE UPDATE ON line_webhook_events FOR EACH ROW EXECUTE FUNCTION ${functionName}()`);
        assert.equal(await line.processLineEvent(String((await row(e)).id), config), 'failed');
        assert.equal((await pool.query(`SELECT is_called FROM ${sequenceName}`)).rows[0].is_called, true, 'Trigger interrupted after core message/case/customer/extraction writes');
        const failed = await row(e);
        assert.equal(failed.status, 'failed'); assert.equal(failed.attempts, 1); assert.equal(failed.message_id, null);
        assert.equal(failed.last_error, 'processing_failed');
        assert(new Date(failed.next_attempt_at).getTime() > Date.now());
        assert.equal(await line.processLineEvent(String(failed.id), config), 'skipped', 'Backoff prevents early retries');
        assert.deepEqual(await counts(), before, 'No orphan messages/cases/customers/extractions/reviews/history/alerts');
        const healthy = event('healthy-during-failure');
        await accept([healthy]);
        assert.equal(await line.processLineEvent(String((await row(healthy)).id), config), 'processed', 'A failed conversation does not block another conversation');
        await message(healthy);
      } finally {
        await pool.query(`DROP TRIGGER IF EXISTS ${triggerName} ON line_webhook_events`);
        await pool.query(`DROP FUNCTION IF EXISTS ${functionName}()`);
        await pool.query(`DROP SEQUENCE ${sequenceName}`);
      }
      const receipt = await accept([{...e, deliveryContext: {isRedelivery: true}}]);
      assert.equal(receipt.acceptedCount, 0); assert.equal(receipt.duplicateCount, 1);
      assert((await pool.query('SELECT next_attempt_at<=now() AS due FROM line_webhook_events WHERE id=$1', [(await row(e)).id])).rows[0].due);
      await drain();
      const m = await message(e);
      assert.equal((await row(e)).attempts, 2); assert.equal((await row(e)).last_error, null);
      assert.equal((await pool.query('SELECT count(*)::int AS n FROM ai_extractions WHERE message_id=$1', [m.id])).rows[0].n, 1);
      await accept([e]); await drain(); await message(e);
      assert.equal((await row(e)).attempts, 2);
    });

    await test('Status follows environment and reports durable inbox state without exposing credentials', async () => {
      process.env.LINE_CHANNEL_ID = config.channelId;
      process.env.LINE_CHANNEL_SECRET = config.channelSecret;
      process.env.LINE_CHANNEL_ACCESS_TOKEN = '';
      const status = await line.getLineStatus();
      assert.equal(status.configured, true); assert.equal(status.connectionId, connectionId);
      assert.equal(status.profileLookupConfigured, false);
      assert.equal(status.pendingCount, 0); assert.equal(status.failedCount, 0); assert(status.lastProcessedAt);
      assert(!JSON.stringify(status).includes(config.channelSecret));
      process.env.LINE_CHANNEL_SECRET = '';
      assert.equal((await line.getLineStatus()).configured, false);
      const raw = body([]);
      await assert.rejects(() => line.acceptLineWebhook(raw, sign(raw)), statusCode(503));
    });
    await test('No external provider, Gmail, or LINE network requests occurred', async () => {assert.equal(networkCalls, 0);});
    console.log(JSON.stringify({ok: results.every(result => result.ok), runId, database, httpIntegration: 'not included; service intake and durable receipt covered', results}, null, 2));
    if (results.some(result => !result.ok)) process.exitCode = 1;
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    await pool.end();
  }
}

main().catch(error => {console.error(error); process.exitCode = 1;});
