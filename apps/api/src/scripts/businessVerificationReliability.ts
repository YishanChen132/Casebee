import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile, readdir} from 'node:fs/promises';
import {createServer} from 'node:http';
import pg from 'pg';
import dotenv from 'dotenv';
import type {BusinessVerificationRequest, BusinessVerificationResult} from '@casebee/shared';

// Must run before any backend import: env.ts otherwise reads the workspace .env.
dotenv.config = () => ({parsed: {}});
const prefix = 'casebee_business_test_';
function guard(url: string) {
  const parsed = new URL(url);
  assert.match(parsed.pathname.slice(1), /^casebee_business_test_[a-z0-9_]+$/);
  assert.equal(parsed.hostname, 'localhost');
  assert.equal(parsed.port, '5432');
}
if (process.env.DATABASE_URL) guard(process.env.DATABASE_URL);
const admin = new pg.Client({connectionString: 'postgresql://casebee:casebee@localhost:5432/postgres'});
const created: string[] = [];
const clients: pg.Client[] = [];
let backendPool: pg.Pool | undefined;
let passed = 0;
let failed = 0;
const migrations = new URL('../../../../database/migrations/', import.meta.url);
const files = (await readdir(migrations)).filter(name => /^00[1-8]_.*\.sql$/.test(name)).sort();
assert.equal(files.length, 8);
const sql008 = await readFile(new URL(files[7], migrations), 'utf8');
const protectedTables = ['customers', 'cases', 'messages', 'customer_identity_links', 'case_message_links', 'cross_platform_link_history'];
async function snapshot(client: pg.Client | pg.Pool, tables: string[]) {
  const result: Record<string, unknown> = {};
  for (const table of tables) {
    result[table] = (await client.query(`SELECT to_jsonb(t) AS row FROM ${table} t ORDER BY id`)).rows;
  }
  return result;
}
async function test(name: string, work: () => Promise<void>) {
  try {
    await work();
    passed++;
    console.log(`PASS ${name}`);
  } catch (error) {
    failed++;
    console.error(`FAIL ${name}`, error);
  }
}
async function database(label: string, count: number) {
  const name = `${prefix}${label}_${randomUUID().replaceAll('-', '')}`;
  assert.match(name, /^casebee_business_test_[a-z0-9_]+$/);
  await admin.query(`CREATE DATABASE "${name}"`);
  created.push(name);
  const url = `postgresql://casebee:casebee@localhost:5432/${name}`;
  guard(url);
  const client = new pg.Client({connectionString: url});
  clients.push(client);
  await client.connect();
  assert.equal((await client.query('SELECT current_database() AS name')).rows[0].name, name);
  for (const file of files.slice(0, count)) {
    await client.query('BEGIN');
    try {
      await client.query(await readFile(new URL(file, migrations), 'utf8'));
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
  }
  console.log(`ISOLATED ${name}: migrations 001-${String(count).padStart(3, '0')}`);
  return {client, url};
}
async function fixtures(client: pg.Client) {
  await client.query(`INSERT INTO customers(id,name,platform,contact_handle) VALUES
    ('owner','Fixture owner','gmail','owner@example.invalid'),
    ('other','Other owner','line','other'), ('parallel','Parallel owner','gmail','parallel'),
    ('mock','Mock owner','gmail','mock'), ('empty','Empty owner','gmail','empty');
    INSERT INTO cases(id,code,customer_id,customer_name,title,platform,status,project_item) VALUES
    ('case-owner','BV-1','owner','Fixture owner','Original','gmail','new','test'),
    ('case-other','BV-2','other','Other owner','Linked','line','new','test'),
    ('case-owner-2','BV-3','owner','Fixture owner','Second','gmail','new','test');
    INSERT INTO messages(id,platform,sender_id,sender_name,text,timestamp,thread_id,case_id) VALUES
    ('message-owner','gmail','sender','Sender','Tax ID 24500001',now(),'thread','case-owner'),
    ('message-other','line','other','Other','Other',now(),'other','case-other'),
    ('message-unassigned','gmail','sender','Sender','Unassigned',now(),'unassigned',NULL);
    INSERT INTO customer_identity_links(id,identity_key,source_message_id,identity_platform,identity_sender_id,original_customer_id,target_customer_id,created_by,activated_by)
    VALUES ('identity-link','gmail:sender','message-owner','gmail','sender','owner','other','test','test');
    INSERT INTO case_message_links(id,message_id,original_case_id,target_case_id,created_by,activated_by)
    VALUES ('case-link','message-owner','case-owner','case-other','test','test');
    INSERT INTO cross_platform_link_history(id,case_link_id,action,actor,version,details)
    VALUES ('link-history','case-link','linked','test',1,'{"fixture":true}');`);
}

const malformedFields = {
  badDate: {Company_Setup_Date: 1070612},
  invalidDate: {Company_Setup_Date: '1131399'},
  badText: {Responsible_Name: {invalid: true}},
  badStatus: {Company_Status_Desc: {invalid: true}},
  badAddress: {Company_Location: {invalid: true}},
  badRegistrar: {Register_Organization_Desc: {invalid: true}},
  badName: {Company_Name: {invalid: true}},
  badCapital: {Capital_Stock_Amount: true},
  badPaidCapital: {Paid_In_Capital_Amount: false},
};
type Mode = 'success' | 'empty' | 'nonarray' | 'malformed' | 'mismatch' | 'json' | 'http' | 'timeout' | 'network' | keyof typeof malformedFields;
let mode: Mode = 'success';
const requests: URL[] = [];
const official = (taxId: string) => ({
  Business_Accounting_NO: taxId, Company_Name: `Official fixture ${taxId}`,
  Company_Status_Desc: 'Registered', Capital_Stock_Amount: '5000000', Paid_In_Capital_Amount: 2500000,
  Responsible_Name: 'Fixture director', Company_Location: 'Fixture address',
  Register_Organization_Desc: 'Fixture registrar', Company_Setup_Date: '1070612', Change_Of_Approval_Data: '1130320',
});
const server = createServer((req, res) => {
  const url = new URL(req.url!, 'http://127.0.0.1');
  requests.push(url);
  const taxId = /Business_Accounting_NO eq (\d{8})/.exec(url.searchParams.get('$filter') ?? '')?.[1] ?? '';
  if (mode === 'timeout') return;
  if (mode === 'network') { req.socket.destroy(); return; }
  res.setHeader('Content-Type', 'application/json');
  if (mode === 'http') { res.writeHead(503); res.end('{"error":"unavailable"}'); return; }
  if (mode === 'json') { res.end('{not JSON'); return; }
  const record = official(taxId);
  if (mode in malformedFields) Object.assign(record, malformedFields[mode as keyof typeof malformedFields]);
  res.end(JSON.stringify(mode === 'empty' ? [] : mode === 'nonarray' ? {data: [record]}
    : mode === 'malformed' ? [{Business_Accounting_NO: taxId}] : mode === 'mismatch'
      ? [{...record, Business_Accounting_NO: '99999999'}] : [record]));
});

try {
  await admin.connect();
  const fresh = await database('fresh', 8);
  await fixtures(fresh.client);
  await test('008 fresh schema, constraints and index', async () => {
    const columns = (await fresh.client.query(`SELECT column_name FROM information_schema.columns
      WHERE table_name='business_verification_attempts'`)).rows.map(row => row.column_name);
    assert.equal(columns.length, 13);
    assert.ok(columns.includes('profile_snapshot') && columns.includes('risk_score_snapshot'));
    const indexes = await fresh.client.query(`SELECT indexname FROM pg_indexes WHERE tablename='business_verification_attempts'`);
    assert.ok(indexes.rows.some(row => row.indexname === 'business_verification_attempts_customer_time'));
    await assert.rejects(fresh.client.query(`INSERT INTO business_verification_attempts
      (id,customer_id,tax_id,requested_provider,outcome,request_occurred,started_at,retained)
      VALUES ('invalid','owner','bad','gcis','success',true,now(),false)`), {code: '23514'});
  });
  await test('007 upgrade and 008 replay preserve all legacy rows and audit rows', async () => {
    const upgrade = await database('upgrade', 7);
    await fixtures(upgrade.client);
    await upgrade.client.query(`INSERT INTO business_profiles(id,customer_id,business_accounting_no,business_name,source,raw_payload)
      VALUES ('legacy-profile','owner','24500001','Legacy GCIS','gcis','{"legacy":true}');
      INSERT INTO business_risk_scores(id,customer_id,business_profile_id,score,risk_level,positive_factors)
      VALUES ('legacy-score','owner','legacy-profile',85,'low','[{"type":"legacy","label":"old","scoreDelta":85}]');`);
    const tables = [...protectedTables, 'business_profiles', 'business_risk_scores'];
    const before = await snapshot(upgrade.client, tables);
    await upgrade.client.query(sql008);
    assert.deepEqual(await snapshot(upgrade.client, tables), before);
    assert.equal((await upgrade.client.query('SELECT count(*) FROM business_verification_attempts')).rows[0].count, '0');
    await upgrade.client.query(`INSERT INTO business_verification_attempts
      (id,customer_id,tax_id,requested_provider,outcome,request_occurred,started_at,retained,profile_snapshot)
      VALUES ('old-attempt','owner','24500001','gcis','success',true,now(),false,'{"legacy":true}')`);
    const allBefore = await snapshot(upgrade.client, [...tables, 'business_verification_attempts']);
    await upgrade.client.query(sql008);
    assert.deepEqual(await snapshot(upgrade.client, [...tables, 'business_verification_attempts']), allBefore);
  });

  process.env.DATABASE_URL = fresh.url;
  guard(process.env.DATABASE_URL);
  process.env.BUSINESS_REGISTRY_PROVIDER = 'gcis';
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  process.env.GCIS_COMPANY_PROFILE_ENDPOINT = `http://127.0.0.1:${address.port}/official`;
  const {pool} = await import('../db/pool.js');
  backendPool = pool;
  const {enrichBusinessRisk, getBusinessVerification, BusinessVerificationInputError} = await import('../services/businessRiskService.js');
  const baseline = await snapshot(fresh.client, protectedTables);
  const request = (customerId = 'owner', taxId = '24500001'): BusinessVerificationRequest => ({customerId, taxId, confirmed: true});
  async function check(input = request()): Promise<BusinessVerificationResult> {
    const result: BusinessVerificationResult = await enrichBusinessRisk(input);
    assert.deepEqual(Object.keys(result).sort(), ['attempt', 'profile', 'riskScore']);
    assert.ok(result.attempt);
    assert.equal(result.attempt.customerId, input.customerId);
    assert.equal(result.attempt.taxId, input.taxId);
    assert.deepEqual(result.attempt.profile, result.profile);
    assert.ok(Date.parse(result.attempt.completedAt) >= Date.parse(result.attempt.startedAt));
    const row = (await fresh.client.query('SELECT * FROM business_verification_attempts WHERE id=$1', [result.attempt.id])).rows[0];
    assert.deepEqual(row.profile_snapshot, result.profile);
    assert.deepEqual(row.risk_score_snapshot, result.riskScore);
    assert.deepEqual(row.context, input.context ?? {});
    assert.equal(row.outcome, result.attempt.outcome);
    assert.equal(row.error_code, result.attempt.errorCode);
    assert.equal(row.request_occurred, result.attempt.requestOccurred);
    assert.equal(row.retained, result.attempt.retained);
    assert.deepEqual(await getBusinessVerification(input.customerId), result);
    return result;
  }
  let original: BusinessVerificationResult;
  await test('real GCIS HTTP adapter maps official-shaped success and canonical context', async () => {
    original = await check({...request(), context: {messageId: 'message-owner', caseId: 'case-owner'}});
    assert.equal(original.attempt!.outcome, 'success');
    assert.equal(original.attempt!.requestOccurred, true);
    assert.equal(original.attempt!.retained, false);
    assert.equal(original.attempt!.errorCode, null);
    assert.equal(original.profile!.source, 'gcis');
    assert.equal(original.profile!.businessAccountingNo, '24500001');
    assert.equal(original.profile!.businessName, 'Official fixture 24500001');
    assert.equal(original.profile!.capitalAmount, 5000000);
    assert.equal(original.profile!.paidInCapitalAmount, 2500000);
    assert.equal(original.profile!.setupDate, '2018-06-12');
    assert.equal(original.profile!.lastChangeDate, '2024-03-20');
    assert.equal(original.profile!.responsibleName, 'Fixture director');
    assert.equal(original.profile!.registeredAddress, 'Fixture address');
    assert.equal(original.profile!.registerOrganization, 'Fixture registrar');
    assert.equal(original.riskScore!.riskLevel, 'unverified');
    assert.equal(original.riskScore!.score, 0);
    assert.deepEqual(original.riskScore!.positiveFactors, []);
    const url = requests.at(-1)!;
    assert.equal(url.searchParams.get('$format'), 'json');
    assert.equal(url.searchParams.get('$top'), '1');
    assert.equal(url.searchParams.get('$filter'), 'Business_Accounting_NO eq 24500001');
    const raw = (await fresh.client.query('SELECT raw_payload FROM business_profiles WHERE id=$1', [original.profile!.id])).rows[0].raw_payload;
    assert.deepEqual(raw, official('24500001'));
  });
  for (const [scenario, outcome, code] of [
    ['empty', 'not_found', null], ['nonarray', 'error', 'invalid_response'],
    ['malformed', 'error', 'invalid_response'], ['mismatch', 'error', 'invalid_response'],
    ['json', 'error', 'invalid_response'], ['http', 'error', 'http_503'],
    ['network', 'error', 'network_error'], ['timeout', 'error', 'timeout'],
  ] as const) {
    await test(`${scenario}: audited ${outcome}/${code}, GCIS preserved, no mock fallback`, async () => {
      mode = scenario;
      const before = await snapshot(fresh.client, ['business_profiles', 'business_risk_scores']);
      const start = Date.now();
      const result = await check();
      if (scenario === 'timeout') {
        const elapsed = Date.now() - start;
        assert.ok(elapsed >= 9500 && elapsed < 20000, `timeout elapsed ${elapsed}ms`);
        console.log(`EVIDENCE real AbortSignal.timeout(10000): ${elapsed}ms`);
      }
      assert.equal(result.attempt!.outcome, outcome);
      assert.equal(result.attempt!.errorCode, code);
      assert.equal(result.attempt!.requestOccurred, true);
      assert.equal(result.attempt!.requestedProvider, 'gcis');
      assert.equal(result.attempt!.retained, true);
      assert.equal(result.riskScore, null);
      assert.deepEqual(result.profile, original!.profile);
      assert.deepEqual(await snapshot(fresh.client, ['business_profiles', 'business_risk_scores']), before);
    });
  }
  await test('empty GCIS does not fall back even for a known mock tax ID', async () => {
    mode = 'empty';
    const result = await check(request('empty'));
    assert.equal(result.attempt!.outcome, 'not_found');
    assert.equal(result.profile, null);
    assert.equal(result.attempt!.retained, false);
  });
  await test('mock hit, mock miss and unconfigured provider preserve GCIS without HTTP', async () => {
    const count = requests.length;
    const before = await snapshot(fresh.client, ['business_profiles', 'business_risk_scores']);
    process.env.BUSINESS_REGISTRY_PROVIDER = 'mock';
    for (const taxId of ['24500001', '12345678']) {
      const result = await check(request('owner', taxId));
      assert.equal(result.attempt!.outcome, 'mock');
      assert.equal(result.attempt!.errorCode, taxId === '12345678' ? 'mock_not_found' : null);
      assert.equal(result.attempt!.requestedProvider, 'mock');
      assert.equal(result.attempt!.requestOccurred, false);
      assert.equal(result.attempt!.retained, true);
      assert.deepEqual(result.profile, original!.profile);
    }
    delete process.env.BUSINESS_REGISTRY_PROVIDER;
    const result = await check();
    assert.equal(result.attempt!.outcome, 'not_queried');
    assert.equal(result.attempt!.errorCode, 'provider_not_configured');
    assert.equal(result.attempt!.requestOccurred, false);
    assert.deepEqual(result.profile, original!.profile);
    assert.equal(requests.length, count);
    assert.deepEqual(await snapshot(fresh.client, ['business_profiles', 'business_risk_scores']), before);
    process.env.BUSINESS_REGISTRY_PROVIDER = 'gcis';
  });
  await test('explicit mock creates only a labeled unverified mock profile', async () => {
    process.env.BUSINESS_REGISTRY_PROVIDER = 'mock';
    const count = requests.length;
    const result = await check(request('mock'));
    assert.equal(result.profile!.source, 'mock');
    assert.equal(result.attempt!.outcome, 'mock');
    assert.equal(result.attempt!.requestOccurred, false);
    assert.equal(result.riskScore!.riskLevel, 'unverified');
    assert.equal(requests.length, count);
    process.env.BUSINESS_REGISTRY_PROVIDER = 'gcis';
  });
  await test('invalid confirmation/ID/customer/context rejects before HTTP or writes', async () => {
    const count = requests.length;
    const tables = [...protectedTables, 'business_profiles', 'business_risk_scores', 'business_verification_attempts'];
    const before = await snapshot(fresh.client, tables);
    const invalid: unknown[] = [null, {}, {...request(), confirmed: false}, {...request(), confirmed: 'true'},
      {...request(), confirmed: undefined}, {...request(), taxId: 24500001}, {...request(), taxId: '1234567'},
      {...request(), taxId: '123456789'}, {...request(), taxId: ' 24500001'}, {...request(), taxId: 'abcdefgh'},
      {...request(), customerId: ''}, request('missing'), {...request(), context: []},
      {...request(), context: {messageId: 7}}, {...request(), context: {caseId: 'missing'}},
      {...request(), context: {caseId: 'case-other'}}, {...request(), context: {messageId: 'message-other'}},
      {...request(), context: {messageId: 'missing'}}, {...request(), context: {messageId: 'message-unassigned'}},
      {...request(), context: {messageId: 'message-owner', caseId: 'case-owner-2'}},
      {...request('other'), context: {messageId: 'message-owner', caseId: 'case-other'}}];
    for (const input of invalid) await assert.rejects(enrichBusinessRisk(input as BusinessVerificationRequest), BusinessVerificationInputError);
    assert.equal(requests.length, count);
    assert.deepEqual(await snapshot(fresh.client, tables), before);
    console.log(`EVIDENCE ${invalid.length} invalid requests rejected; linked display context cannot replace canonical ownership`);
  });
  await test('eight concurrent checks yield one profile and eight distinct immutable attempts', async () => {
    mode = 'success';
    const count = requests.length;
    const results = await Promise.all(Array.from({length: 8}, (_, index) => enrichBusinessRisk(request('parallel', `3100000${index}`))));
    assert.equal(new Set(results.map(result => result.profile!.id)).size, 1);
    assert.equal(new Set(results.map(result => result.attempt!.id)).size, 8);
    assert.equal(requests.length - count, 8);
    assert.equal((await fresh.client.query("SELECT count(*) FROM business_profiles WHERE customer_id='parallel'")).rows[0].count, '1');
    assert.equal((await fresh.client.query("SELECT count(*) FROM business_verification_attempts WHERE customer_id='parallel'")).rows[0].count, '8');
    for (const [index, result] of results.entries()) {
      assert.equal(result.attempt!.outcome, 'success');
      assert.equal(result.profile!.businessAccountingNo, `3100000${index}`);
      const row = (await fresh.client.query('SELECT profile_snapshot FROM business_verification_attempts WHERE id=$1', [result.attempt!.id])).rows[0];
      assert.deepEqual(row.profile_snapshot, result.profile);
    }
  });
  await test('later confirmed tax ID updates same profile without changing historical snapshots', async () => {
    mode = 'success';
    const before = await snapshot(fresh.client, ['business_verification_attempts']);
    const result = await check(request('owner', '53000002'));
    assert.equal(result.profile!.id, original!.profile!.id);
    assert.equal(result.profile!.businessAccountingNo, '53000002');
    const after = await snapshot(fresh.client, ['business_verification_attempts']);
    const newId = result.attempt!.id;
    assert.deepEqual((after.business_verification_attempts as {row: {id: string}}[]).filter(item => item.row.id !== newId), before.business_verification_attempts);
    assert.equal(original!.profile!.businessAccountingNo, '24500001');
    const old = (await fresh.client.query('SELECT profile_snapshot FROM business_verification_attempts WHERE id=$1', [original!.attempt!.id])).rows[0];
    assert.deepEqual(old.profile_snapshot, original!.profile);
  });
  await test('all customers/cases/messages/link rows unchanged byte-for-byte as JSON', async () => {
    assert.deepEqual(await snapshot(fresh.client, protectedTables), baseline);
  });
  for (const scenario of Object.keys(malformedFields) as (keyof typeof malformedFields)[]) {
    await test(`${scenario}: invalid_response retains official profile and risk rows`, async () => {
      mode = scenario;
      const before = await snapshot(fresh.client, ['business_profiles', 'business_risk_scores']);
      const previous = await getBusinessVerification('owner');
      const count = requests.length;
      const result = await check();
      console.log(`EVIDENCE ${scenario}: outcome=${result.attempt!.outcome}, errorCode=${result.attempt!.errorCode}, setupDate=${result.profile?.setupDate}`);
      assert.equal(result.attempt!.outcome, 'error');
      assert.equal(result.attempt!.errorCode, 'invalid_response');
      assert.equal(result.attempt!.requestOccurred, true);
      assert.equal(result.attempt!.requestedProvider, 'gcis');
      assert.equal(result.attempt!.retained, true);
      assert.equal(result.riskScore, null);
      assert.equal(requests.length, count + 1);
      assert.deepEqual(result.profile, previous.profile);
      assert.deepEqual(await snapshot(fresh.client, ['business_profiles', 'business_risk_scores']), before);
    });
  }
  const stubEndpoint = process.env.GCIS_COMPANY_PROFILE_ENDPOINT!;
  for (const [label, endpoint] of [
    ['empty', ''], ['malformed', 'not a URL'], ['ftp', 'ftp://127.0.0.1/official'],
    ['file', 'file:///nonexistent-business-verification-fixture'],
    ['credentials', stubEndpoint.replace('http://', 'http://fixture:fixture@')],
  ]) {
    await test(`invalid endpoint ${label}: not_queried/invalid_endpoint, no HTTP, official data retained`, async () => {
      const count = requests.length;
      const before = await snapshot(fresh.client, ['business_profiles', 'business_risk_scores']);
      const previous = await getBusinessVerification('owner');
      process.env.GCIS_COMPANY_PROFILE_ENDPOINT = endpoint;
      try {
        const result = await check();
        assert.equal(result.attempt!.outcome, 'not_queried');
        assert.equal(result.attempt!.errorCode, 'invalid_endpoint');
        assert.equal(result.attempt!.requestOccurred, false);
        assert.equal(result.attempt!.requestedProvider, 'gcis');
        assert.equal(result.attempt!.retained, true);
        assert.equal(result.riskScore, null);
        assert.deepEqual(result.profile, previous.profile);
        assert.equal(requests.length, count);
        assert.deepEqual(await snapshot(fresh.client, ['business_profiles', 'business_risk_scores']), before);
      } finally {
        process.env.GCIS_COMPANY_PROFILE_ENDPOINT = stubEndpoint;
      }
    });
  }
  await test('protected rows remain unchanged after malformed-field and endpoint probes', async () => {
    assert.deepEqual(await snapshot(fresh.client, protectedTables), baseline);
  });
  console.log(`RESULT ${passed} passed; ${failed} failed`);
  if (failed) process.exitCode = 1;
} finally {
  server.closeAllConnections();
  if (server.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  await backendPool?.end();
  for (const client of clients) await client.end();
  for (const name of created.reverse()) {
    assert.match(name, /^casebee_business_test_[a-z0-9_]+$/);
    await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`);
    console.log(`CLEANUP dropped ${name}`);
  }
  await admin.end();
}
