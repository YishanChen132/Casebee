import assert from 'node:assert/strict';
import {createHash, createHmac} from 'node:crypto';
import pg from 'pg';

const origin = process.env.FIXTURE_HTTP;
assert.match(origin ?? '', /^http:\/\/127\.0\.0\.1:[1-9][0-9]{3,4}$/);
const fixtureDbPort = Number(process.env.FIXTURE_DB_PORT);
assert.ok(Number.isInteger(fixtureDbPort) && fixtureDbPort > 1024 && fixtureDbPort < 65536);

async function updateFixture(sql, value) {
  const client = new pg.Client({
    host: '127.0.0.1', port: fixtureDbPort, database: 'casebee_test_gmail', user: 'postgres',
    ssl: {rejectUnauthorized: true, servername: 'localhost'},
  });
  try {
    await client.connect();
    const {rowCount} = await client.query(sql, value === undefined ? [] : [value]);
    if (value !== undefined) assert.equal(rowCount, 1);
  } finally {
    await client.end();
  }
}

async function send(path, {session = new Map(), method = 'GET', csrf = false, body, status = 200, errorCode} = {}) {
  const headers = {Accept: 'application/json', Cookie: Array.from(session, ([name, value]) => name + '=' + value).join('; ')};
  if (csrf) headers['X-CSRF-Token'] = session.get('casebee_csrf');
  if (body) headers['Content-Type'] = 'application/json';
  const response = await fetch(origin + path, {
    method, headers, body: body ? JSON.stringify(body) : undefined, redirect: 'manual', signal: AbortSignal.timeout(12_000),
  });
  for (const cookie of response.headers.getSetCookie()) {
    const [pair] = cookie.split(';');
    const separator = pair.indexOf('=');
    const name = pair.slice(0, separator);
    const value = pair.slice(separator + 1);
    if (value) session.set(name, value);
    else session.delete(name);
  }
  const result = await response.text();
  assert.ok(!/fixture-(?:access|refresh|page|line-secret|line-token)-|synthetic provider error marker/.test(result), 'Response leaked provider details');
  assert.equal(response.status, status, path.split('?')[0]);
  if (errorCode) assert.equal(JSON.parse(result).error?.code, errorCode);
  return response.headers.get('content-type')?.includes('json') ? JSON.parse(result).data : result;
}

async function finishLogin(account, session) {
  const {url} = await send('/api/auth/google/start', {session});
  const query = new URL(url).searchParams;
  const callback = new URLSearchParams({state: query.get('state'), code: account + ':' + query.get('nonce')});
  await send('/api/auth/google/callback?' + callback, {session, status: 302});
}

async function login(account, session = new Map()) {
  await finishLogin(account, session);
  await send('/api/auth/csrf', {session});
  return session;
}

const gmail = '/api/integrations/gmail/';
const post = (path, session, status = 200, csrf = true) => send(gmail + path, {session, method: 'POST', status, csrf});
const callback = (session, state, code, status = 200) => send(gmail + 'callback?' + new URLSearchParams({state, code}), {session, status});
const status = (session) => send(gmail + 'status', {session});

async function startConsent(session) {
  const {url} = await post('auth', session);
  const query = new URL(url).searchParams;
  assert.match(query.get('scope'), /gmail.readonly/);
  return query.get('state');
}

const accountA = await login('A');
const accountB = await login('B');
const userA = await send('/api/auth/me', {session: accountA});
const userB = await send('/api/auth/me', {session: accountB});
assert.notEqual(userA.workspaceId, userB.workspaceId);

const unapprovedAccount = new Map();
await finishLogin('C', unapprovedAccount);
await send('/api/auth/me', {session: unapprovedAccount, status: 401});

await send(gmail + 'status', {status: 401});
await post('auth', accountA, 403, false);
const denied = await startConsent(accountA);
const deniedCookies = new Map(accountA);
assert.match(await callback(accountA, denied, 'denied', 400), /\(invalid_grant\)/);
assert.match(await callback(deniedCookies, denied, 'A', 400), /\(invalid_state\)/);
assert.match(await callback(accountA, await startConsent(accountA), 'client-rejected', 503), /\(oauth_client_rejected\)/);
assert.match(await callback(accountA, await startConsent(accountA), 'scope-denied', 400), /\(gmail_scope_missing\)/);
const expired = await startConsent(accountA);
await updateFixture("UPDATE integration_oauth_states SET expires_at = now() - interval '1 second' WHERE state_hash = $1",
  createHash('sha256').update(expired).digest('hex'));
assert.match(await callback(accountA, expired, 'A', 400), /\(invalid_state\)/);
const pending = await startConsent(accountA);
const stolenState = new Map(accountB);
stolenState.set('casebee_gmail_state', accountA.get('casebee_gmail_state'));
stolenState.set('casebee_gmail_verifier', accountA.get('casebee_gmail_verifier'));
assert.match(await callback(stolenState, pending, 'B', 400), /\(invalid_state\)/);
const replayCookies = new Map(accountA);
assert.match(await callback(accountA, pending, 'A'), /Gmail 已連接/);
assert.match(await callback(replayCookies, pending, 'A', 400), /\(invalid_state\)/);
assert.equal((await status(accountA)).accountEmail, 'A@example.test');
assert.equal((await status(accountB)).connected, false);

await post('poll', accountA, 403, false);
const firstPage = await post('poll', accountA);
assert.equal(firstPage.importedCount, 1);
assert.equal(firstPage.hasMore, true);
const repeat = await post('poll', accountA);
assert.equal(repeat.importedCount, 0);
assert.equal(repeat.skippedCount, 2);
const skippedA = await send(gmail + 'skipped', {session: accountA});
assert.equal(skippedA.length, 1);
assert.equal(skippedA[0].gmailMessageId, 'newsletter-1');
assert.deepEqual(await send(gmail + 'skipped', {session: accountB}), []);
await updateFixture('REVOKE UPDATE ON public.gmail_skipped_messages FROM casebee_app');
await send(gmail + 'poll', {session: accountA, method: 'POST', csrf: true, status: 503, errorCode: 'database_permission'});
await updateFixture('GRANT UPDATE ON public.gmail_skipped_messages TO casebee_app');
const cases = await send('/api/cases', {session: accountA});
const customers = await send('/api/customers', {session: accountA});
const messages = await send('/api/messages', {session: accountA});
assert.equal(cases.length, 1);
assert.equal(customers.length, 1);
assert.equal(messages.length, 1);
assert.equal(messages[0].caseId, cases[0].id);

const casePath = '/api/cases/' + cases[0].id;
const customerDetails = '/api/customers/' + customers[0].id + '/details';
const messagePath = '/api/messages/' + messages[0].id;
const details = await send(casePath + '/details', {session: accountA});
assert.ok(details.aiExtractions.length);
await send(messagePath + '/review', {session: accountA});
await send(messagePath + '/reanalyze', {method: 'POST', session: accountA, csrf: true});
await send('/api/rules/status', {session: accountA});
await send(customerDetails, {session: accountA});

for (const path of ['/api/cases', '/api/customers', '/api/messages']) {
  assert.deepEqual(await send(path, {session: accountB}), []);
}
await send(casePath + '/details', {session: accountB, status: 404});
await send(customerDetails, {session: accountB, status: 404});
await callback(accountB, await startConsent(accountB), 'B');
await callback(accountB, await startConsent(accountB), 'access-only-B');
assert.equal((await post('poll', accountB)).importedCount, 1);
const skippedB = await send(gmail + 'skipped', {session: accountB});
assert.equal(skippedB.length, 1);
assert.notEqual(skippedB[0].id, skippedA[0].id);
assert.notEqual((await send('/api/cases', {session: accountB}))[0].id, cases[0].id);
await send(casePath, {method: 'PATCH', session: accountB, csrf: true, body: {status: '進行中'}, status: 404});

const oldSession = new Map(accountA);
await send('/api/auth/logout', {session: accountA, method: 'POST', csrf: true});
await send('/api/messages', {session: accountA, status: 401});
await send('/api/messages', {session: oldSession, status: 401});
await login('A', accountA);
assert.equal((await send('/api/auth/me', {session: accountA})).workspaceId, userA.workspaceId);
assert.equal((await send('/api/cases', {session: accountA}))[0].id, cases[0].id);
assert.equal((await send('/api/customers', {session: accountA}))[0].id, customers[0].id);
assert.equal((await status(accountA)).hasMore, true);

const nextPage = await send(gmail + 'poll', {session: accountA, method: 'POST', csrf: true, body: {continue: true}});
assert.equal(nextPage.importedCount, 1);
assert.equal(nextPage.hasMore, false);
assert.equal((await send('/api/messages', {session: accountA})).length, 2);
assert.equal((await send('/api/messages', {session: accountB})).length, 1);
assert.equal((await status(accountB)).hasMore, true);
assert.equal((await post('poll', accountA)).importedCount, 0);

const renewal = await startConsent(accountA);
await updateFixture('UPDATE platform_connections SET expiry_date = 0 WHERE workspace_id = $1 AND disabled_at IS NULL',
  userA.workspaceId);
assert.equal((await status(accountA)).connected, false);
await send(gmail + 'poll', {session: accountA, method: 'POST', csrf: true, status: 409, errorCode: 'expired_without_refresh'});
await send('/api/auth/logout', {session: accountA, method: 'POST', csrf: true});
await login('A', accountA);
assert.match(await callback(accountA, renewal, 'A'), /Gmail 已連接/);
assert.equal((await status(accountA)).connected, true);
for (const [providerCode, httpStatus, errorCode] of [
  ['api-disabled-A', 503, 'gmail_api_disabled'],
  ['refresh-rejected-A', 409, 'refresh_rejected'],
]) {
  await callback(accountA, await startConsent(accountA), providerCode);
  await send(gmail + 'poll', {session: accountA, method: 'POST', csrf: true, status: httpStatus, errorCode});
}

await post('disconnect', accountA, 403, false);
const beforeDisconnect = await startConsent(accountA);
const pendingCookies = new Map(accountA);
await post('disconnect', accountA);
assert.equal((await status(accountA)).connected, false);
assert.equal((await status(accountA)).hasMore, false);
await callback(pendingCookies, beforeDisconnect, 'A', 400);
await send(gmail + 'poll', {session: accountA, method: 'POST', csrf: true, status: 409, errorCode: 'not_connected'});
assert.equal((await send('/api/cases', {session: accountA}))[0].id, cases[0].id);
assert.equal((await status(accountB)).connected, true);

const lineEnabled = process.env.FIXTURE_LINE_WORKSPACE === 'true';
for (const path of ['/api/linking/cases/other', ...(lineEnabled ? [] : ['/api/integrations/line/status'])]) {
  await send(path, {session: accountA, status: 503});
}
for (const path of ['/api/demo/import', '/api/messages/import', ...(lineEnabled ? [] : ['/api/webhooks/line'])]) {
  await send(path, {session: accountA, method: 'POST', csrf: true, body: {}, status: 503});
}
console.log('Gmail Workspace HTTP scenario passed');

if (lineEnabled) {
  const line = '/api/integrations/line/';
  const lineStatus = (session) => send(line + 'status', {session});
  const linePost = (path, session, options = {}) => send(line + path, {session, method: 'POST', csrf: true, ...options});
  const credentials = (account) => ({
    channelId: account === 'A' ? '10001' : '10002',
    channelSecret: 'fixture-line-secret-' + account,
    accessToken: 'fixture-line-token-' + account,
  });
  const event = (id, messageId = id, sender = 'fixture-sender') => ({
    webhookEventId: id, timestamp: Date.parse('2026-11-30T10:00:00Z'), type: 'message',
    source: {type: 'user', userId: sender},
    message: {id: messageId, type: 'text', text: '您好，我想委託品牌 Logo 設計，預算 NT$25000，交付 3 張設計圖，請提供報價。'},
  });
  async function webhook(destination, signer, events, expected, tamper = false) {
    const raw = JSON.stringify({destination: 'U' + destination.toLowerCase().repeat(32), events}, null, 2);
    const headers = {'Content-Type': 'application/json'};
    if (signer) headers['X-Line-Signature'] = createHmac('sha256', credentials(signer).channelSecret).update(raw).digest('base64');
    const response = await fetch(origin + '/api/webhooks/line', {
      method: 'POST', body: raw + (tamper ? '\n' : ''), headers, signal: AbortSignal.timeout(12_000),
    });
    assert.equal(response.status, expected);
    const result = await response.json();
    assert.doesNotMatch(JSON.stringify(result), /connectionId|workspaceId|fixture-line-(secret|token)-/);
    return result;
  }
  const lineMessages = async (session) => (await send('/api/messages', {session})).filter((message) => message.platform === 'LINE');

  await send(line + 'status', {status: 401});
  await linePost('connections', accountA, {status: 403, csrf: false, body: credentials('A')});
  await linePost('connections', accountA, {status: 400, body: {...credentials('A'), channelId: '10002'}});
  await linePost('connections', accountA, {status: 400, body: {...credentials('A'), accessToken: 'invalid'}});
  assert.equal((await lineStatus(accountA)).configured, false);
  assert.equal((await lineStatus(accountB)).configured, false);
  const firstConnection = await linePost('connections', accountA, {status: 201, body: credentials('A')});
  await linePost('connections', accountB, {status: 409, body: credentials('A')});
  await updateFixture("UPDATE integration_connection_routes SET external_account_subject = '10001' WHERE connection_id = $1", firstConnection.id);
  const repairedConnection = await linePost('connections', accountA, {status: 201, body: credentials('A')});
  assert.equal(repairedConnection.id, firstConnection.id);
  await linePost('connections', accountB, {status: 201, body: credentials('B')});
  assert.equal((await lineStatus(accountA)).webhookVerified, false);
  assert.equal((await lineStatus(accountB)).channelId, '10002');

  await webhook('A', null, [event('same')], 401);
  await webhook('A', 'B', [event('same')], 401);
  await webhook('A', 'A', [event('same')], 401, true);
  await webhook('C', 'A', [event('same')], 401);
  assert.equal((await lineStatus(accountA)).webhookVerified, false);
  assert.deepEqual(await lineMessages(accountA), []);
  await webhook('A', 'A', [], 200);
  assert.equal((await lineStatus(accountA)).webhookVerified, true);
  assert.equal((await lineStatus(accountB)).webhookVerified, false);

  // Simulate a rolled-back import after the webhook receipt was committed.
  await updateFixture('REVOKE INSERT ON public.messages FROM casebee_app');
  assert.equal((await webhook('A', 'A', [event('same')], 503)).error.message, 'LINE_IMPORT_RETRY');
  await updateFixture('GRANT INSERT ON public.messages TO casebee_app');
  assert.equal((await lineStatus(accountA)).failedCount, 1);
  assert.equal((await webhook('A', 'A', [event('same'), event('second')], 200)).acceptedCount, 1);
  assert.equal((await webhook('A', 'A', [event('same'), event('different-event', 'same')], 200)).duplicateCount, 2);
  assert.deepEqual(await lineMessages(accountB), []);
  await webhook('B', 'B', [event('same')], 200);
  const [messagesA, messagesB] = await Promise.all([lineMessages(accountA), lineMessages(accountB)]);
  assert.equal(messagesA.length, 2);
  assert.equal(messagesB.length, 1);
  assert.ok(messagesA.every((message) => message.caseId && message.caseId === messagesA[0].caseId));
  assert.notEqual(messagesA[0].caseId, messagesB[0].caseId);
  const lineCase = await send('/api/cases/' + messagesA[0].caseId + '/details', {session: accountA});
  assert.ok(lineCase.aiExtractions.length);
  await send('/api/cases/' + messagesA[0].caseId + '/details', {session: accountB, status: 404});

  await linePost('disconnect', accountA, {csrf: false, status: 403});
  await linePost('disconnect', accountA);
  assert.equal((await lineStatus(accountA)).configured, false);
  await webhook('A', 'A', [event('after-disconnect')], 401);
  assert.deepEqual(await lineMessages(accountA), messagesA);
  await webhook('B', 'B', [event('after-A-disconnect')], 200);
  await linePost('disconnect', accountB);
  await linePost('connections', accountB, {status: 409, body: credentials('A')});
  await linePost('connections', accountA, {status: 201, body: credentials('A')});
  assert.equal((await lineStatus(accountA)).webhookVerified, false);
  await webhook('A', 'A', [event('after-reconnect')], 200);
  await linePost('disconnect', accountA);
  assert.equal((await status(accountB)).connected, true);
  const {chromium, expect} = await import('@playwright/test');
  const browser = await chromium.launch();
  try {
    for (const width of [390, 1280]) {
      const context = await browser.newContext({viewport: {width, height: 850}, serviceWorkers: 'block'});
      await context.route('**/*', (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
      await context.addCookies(Array.from(accountA, ([name, value]) => ({
        name, value, domain: '127.0.0.1', path: '/', sameSite: 'Lax',
        httpOnly: name !== 'casebee_csrf',
      })));
      await context.addInitScript((userId) => localStorage.setItem('casebee:onboarding-complete:v2:' + userId, 'true'), userA.id);
      const page = await context.newPage();
      await page.goto(origin);
      await page.getByRole('button', {name: '設定', exact: true}).click();
      const lineCard = page.getByRole('region', {name: 'LINE', exact: true});
      const gmailCard = page.getByRole('region', {name: 'Gmail', exact: true});
      await expect(lineCard).toContainText('尚未設定');
      await expect(gmailCard.getByRole('button', {name: '連接 Gmail'})).toBeEnabled();
      await expect(lineCard.getByRole('button', {name: '儲存 LINE 憑證'})).toBeDisabled();
      await lineCard.getByLabel('Channel ID', {exact: true}).fill(credentials('A').channelId);
      await lineCard.getByLabel('Channel Secret', {exact: true}).fill(credentials('A').channelSecret);
      await lineCard.getByLabel('Channel Access Token', {exact: true}).fill('invalid');
      await lineCard.getByRole('button', {name: '儲存 LINE 憑證'}).click();
      await expect(lineCard.getByRole('alert')).toContainText('無法驗證 LINE 頻道');
      await expect(lineCard.getByLabel('Channel Secret', {exact: true})).toHaveValue('');
      await lineCard.getByLabel('Channel Secret', {exact: true}).fill(credentials('A').channelSecret);
      await lineCard.getByLabel('Channel Access Token', {exact: true}).fill(credentials('A').accessToken);
      await lineCard.getByRole('button', {name: '儲存 LINE 憑證'}).click();
      await expect(lineCard).toContainText('已設定，待驗證');
      await expect(lineCard.getByLabel('Channel Secret', {exact: true})).toHaveValue('');
      await webhook('A', 'A', [], 200);
      await page.getByRole('button', {name: '重新檢查連線'}).click();
      await expect(lineCard).toContainText('已連接');
      assert.ok(await lineCard.evaluate((card) => card.scrollWidth <= card.clientWidth), 'LINE card overflow at ' + width + 'px');
      await lineCard.getByRole('button', {name: '解除 LINE 連線'}).click();
      await expect(lineCard).toContainText('尚未設定');
      await context.close();
    }
    console.log('LINE and Gmail Settings Chromium scenario passed at 390px and 1280px');
  } finally {
    await browser.close();
  }
  console.log('LINE Workspace signed receipt, retry, deduplication, case import, isolation and disconnect passed');
}
