import assert from 'node:assert/strict';
import {spawn, execFileSync} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {readFile, readdir, mkdir, mkdtemp, writeFile, unlink, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:net';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {chromium, expect} from '@playwright/test';
import pg from 'pg';

// Run: node --import ./tests/browser/linking-guard.mjs tests/browser/linking-acceptance.mjs
const root = fileURLToPath(new URL('../../', import.meta.url));
const owned = /^(tests\/browser\/linking-|docs\/27-linking-browser-acceptance\.md|docs\/acceptance\/linking-browser\/)/;
const git = (...args) => execFileSync('git', args, {cwd: root, encoding: 'utf8'});
const digest = value => createHash('sha256').update(value).digest('hex');
async function worktree() {
  const entries = git('status', '--porcelain', '--untracked-files=all').trimEnd().split('\n').filter(Boolean).filter(line => !owned.test(line.slice(3)));
  const hashes = [];
  for (const line of entries) {
    const path = line.slice(3);
    assert(!/(^|\/)\.env(?:\.|$)/.test(path), 'Do not read environment files');
    hashes.push([line, digest(await readFile(new URL(path, new URL('../../', import.meta.url))))]);
  }
  return hashes;
}
const baseline = await worktree();
const database = `casebee_link_test_browser_${randomUUID().replaceAll('-', '')}`;
assert.match(database, /^casebee_link_test_browser_[a-f0-9]+$/);
const token = `synthetic-browser-${randomUUID()}`;
const secrets = [token];
const redact = text => secrets.reduce((s, secret) => s.replaceAll(secret, '[redacted]'), String(text))
  .replace(/postgres(?:ql)?:\/\/[^\s'"`]+/gi, '[database connection redacted]')
  .replace(/Bearer\s+[^\s'"`]+/gi, 'Bearer [redacted]');
const children = [];
const results = [];
const shots = [];
const evidence = [];
const layouts = [];
let resolveRequests = 0;
let editedUiVerified = false;
let fontDirectory;
let browser, context, page, admin, db, created = false;
let cleanup = 'not started';
const outputDir = new URL('../../docs/acceptance/linking-browser/', import.meta.url);
const environment = {PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'test',
  AI_PROVIDER: 'rule', BUSINESS_REGISTRY_PROVIDER: '', GMAIL_AUTO_POLL_ENABLED: 'false', LINE_WORKER_ENABLED: 'false',
  GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '', GOOGLE_REDIRECT_URI: '', OPENAI_API_KEY: '', GEMINI_API_KEY: '',
  LINE_CHANNEL_ID: '', LINE_CHANNEL_SECRET: '', LINE_CHANNEL_ACCESS_TOKEN: '', CROSS_PLATFORM_LINK_OPERATORS: ''};
const guard = fileURLToPath(new URL('./linking-guard.mjs', import.meta.url));
async function port() {
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const number = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return number;
}
function child(args, env) {
  const process = spawn(globalThis.process.execPath, ['--import', guard, ...args], {cwd: root, env, stdio: ['ignore', 'pipe', 'pipe']});
  const item = {process, log: ''};
  children.push(item);
  for (const pipe of [process.stdout, process.stderr]) pipe.on('data', data => {item.log = (item.log + redact(data)).slice(-24000);});
  return item;
}
async function ready(item, marker) {
  for (let i = 0; i < 600; i++) {
    if (item.log.includes(marker)) return;
    assert.equal(item.process.exitCode, null, `Child exited: ${item.log}`);
    await delay(100);
  }
  throw new Error(`Child readiness timeout: ${item.log}`);
}
async function stop(item) {
  const child = item.process;
  if (child.exitCode !== null || child.signalCode !== null) return;
  const done = new Promise(resolve => child.once('exit', resolve));
  child.kill('SIGTERM');
  const timer = setTimeout(() => child.kill('SIGKILL'), 4000);
  try {await done;} finally {clearTimeout(timer);}
}
async function screenshot(name, locator) {
  const path = new URL(`${name}.png`, outputDir);
  // Viewport screenshots preserve nested scroll-container clipping, unlike tall element captures.
  if (locator) await locator.scrollIntoViewIfNeeded();
  await page.screenshot({path: fileURLToPath(path), mask: [page.locator('input[type=password]')], fullPage: false});
  shots.push(`docs/acceptance/linking-browser/${name}.png`);
}
async function test(name, work, status = 'PASS') {
  try {await work(); results.push({name, status}); console.log(`${status} ${name}`);}
  catch (error) {
    const reason = redact(error.message);
    results.push({name, status: 'FAIL', reason});
    console.log(`FAIL ${name}: ${reason}`);
    if (page && !page.isClosed()) await screenshot(`failure-${results.length}`).catch(() => {});
  }
}
const panel = () => page.locator('section.detail-section').filter({has: page.getByRole('heading', {name: '跨平台連結與解除', exact: true})});
async function assertModalLayout(label) {
  await expect(panel()).toHaveClass(/cross-platform-link-panel/);
  await page.evaluate(() => document.fonts.ready);
  const measure = () => panel().evaluate(element => {
    const body = element.closest('.case-modal__body');
    if (!body) throw new Error('Layout assertion requires a modal');
    const widths = [body, element, ...element.querySelectorAll('.detail-card, article, pre')].map((node, index) => ({
      node: index === 0 ? 'modal body' : index === 1 ? 'link panel' : `${node.tagName.toLowerCase()} ${index - 1}`,
      width: node.clientWidth, content: node.scrollWidth,
    }));
    return {viewport: innerWidth, widths, reviews: element.querySelectorAll('div.detail-card > strong').length,
      historyBlocks: element.querySelectorAll('pre').length};
  });
  const metrics = await measure();
  for (const item of metrics.widths) assert(item.content <= item.width + 1,
    `${label}: ${item.node} horizontally overflows (${item.content} > ${item.width}+1)`);
  const controls = panel().locator('input, textarea, select, button');
  const count = await controls.count();
  for (let index = 0; index < count; index++) {
    const control = controls.nth(index);
    await control.scrollIntoViewIfNeeded();
    const bounds = await control.evaluate(element => {
      const panel = element.closest('.cross-platform-link-panel').getBoundingClientRect();
      const body = element.closest('.case-modal__body').getBoundingClientRect();
      const rect = element.getBoundingClientRect();
      return {tag: element.tagName.toLowerCase(), left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
        clipLeft: Math.max(0, panel.left, body.left), clipRight: Math.min(innerWidth, panel.right, body.right),
        clipTop: Math.max(0, panel.top, body.top), clipBottom: Math.min(innerHeight, panel.bottom, body.bottom)};
    });
    assert(bounds.left >= bounds.clipLeft - 1 && bounds.right <= bounds.clipRight + 1 &&
      bounds.top >= bounds.clipTop - 1 && bounds.bottom <= bounds.clipBottom + 1,
    `${label}: scrolled ${bounds.tag} ${index} outside panel/modal viewport: ${JSON.stringify(bounds)}`);
  }
  for (const item of (await measure()).widths) assert(item.content <= item.width + 1, `${label}: overflow after scrolling ${item.node}`);
  layouts.push({label, viewport: metrics.viewport, body: metrics.widths[0], panel: metrics.widths[1], controls: count,
    reviews: metrics.reviews, historyBlocks: metrics.historyBlocks});
  console.log(`LAYOUT_PASS ${label}: viewport=${metrics.viewport}; body=${metrics.widths[0].width}/${metrics.widths[0].content}; panel=${metrics.widths[1].width}/${metrics.widths[1].content}; ${count} control bounds checked`);
}
const nav = async name => {
  const close = page.locator('.case-modal__close');
  if (await close.count()) await close.click();
  await page.getByRole('navigation', {name: 'Primary navigation'}).getByRole('button', {name, exact: true}).click();
};
async function load() {
  await panel().getByLabel('操作人員權杖').fill(token);
  await panel().getByRole('button', {name: '載入授權資料', exact: true}).click();
  await expect(panel().getByRole('status')).toHaveText('已載入授權資料。');
}
async function saved() {await expect(panel().getByRole('status')).toHaveText('已儲存並重新載入授權資料。');}
const row = field => panel().locator('div.detail-card').filter({has: page.locator('strong').filter({hasText: new RegExp(`^${field} / 待確認`)})});
const reviewById = id => panel().locator('div.detail-card').filter({hasText: id});
const editor = field => panel().getByLabel(new RegExp(`^修改後的值（${field}）`));
const resolveResponse = response => /\/api\/linking\/reviews\/[^/]+\/resolve$/.test(response.url()) && response.request().method() === 'POST';
async function clickSaved(button) {await button.click(); await saved();}
async function snapshot(tables = ['cases', 'ai_review_items', 'ai_review_history']) {
  const rows = {};
  for (const table of tables) rows[table] = (await db.query(`SELECT to_jsonb(t) AS row FROM ${table} t ORDER BY id`)).rows;
  return rows;
}
async function openEdit(id, field, value) {
  await reviewById(id).getByRole('button', {name: '修改後採用', exact: true}).click();
  await editor(field).fill(value);
}
async function noEditMutation(work) {
  const before = await snapshot();
  const count = resolveRequests;
  await work(); await delay(200);
  assert.equal(resolveRequests, count, 'Invalid/cancel/reset must not submit a review request');
  assert.deepEqual(await snapshot(), before, 'Invalid/cancel/reset must not mutate persisted state');
}
async function invalidEdit(field, value) {
  await noEditMutation(async () => {
    await editor(field).fill(value);
    const submit = panel().getByRole('button', {name: '送出修改', exact: true});
    if (await submit.isEnabled()) await submit.click();
    await expect(editor(field)).toBeVisible();
    await expect(panel().getByRole('status')).toHaveText(field === 'quoteAmount' ? '報價必須為非負安全整數。'
      : value === '{broken JSON' ? 'JSON 格式不正確。' : '交付項目格式不正確，請檢查 name、quantity、unit。');
  });
}
async function submitEdit(id, {double = false, status = 200} = {}) {
  const count = resolveRequests;
  const response = page.waitForResponse(resolveResponse);
  // Hold the first real server response while two physical clicks exercise the busy guard.
  const pattern = `**/api/linking/reviews/${id}/resolve`;
  const handler = async route => {const response = await route.fetch(); await delay(250); await route.fulfill({response});};
  if (double) await page.route(pattern, handler);
  try {
    const submit = panel().getByRole('button', {name: '送出修改', exact: true});
    if (double) await submit.dblclick(); else await submit.click();
    assert.equal((await response).status(), status);
    if (status === 200) await saved();
    else await expect(panel().getByRole('status')).toContainText('連結操作失敗');
    await delay(100);
    assert.equal(resolveRequests - count, 1, 'One edit submission must produce exactly one request');
  } finally {if (double) await page.unroute(pattern, handler);}
}
async function assertEdited(id, field, column, finalValue, previous, suggested) {
  const item = (await db.query('SELECT * FROM ai_review_items WHERE id=$1', [id])).rows[0];
  assert.equal(item.status, 'edited');
  assert.deepEqual((await db.query(`SELECT ${column} AS value FROM cases WHERE id='browser-target-case'`)).rows[0].value, finalValue);
  const history = (await db.query('SELECT * FROM ai_review_history WHERE review_item_id=$1', [id])).rows;
  assert.equal(history.length, 1, 'Edited review must have exactly one audit row, including double-submit');
  assert.equal(history[0].action, 'edit');
  assert.equal(history[0].actor, 'synthetic-browser-operator');
  assert.equal(history[0].field, field);
  assert.deepEqual(history[0].previous_value, previous);
  assert.deepEqual(history[0].suggested_value, suggested);
  assert.deepEqual(history[0].final_value, finalValue);
  await expect(reviewById(id)).toBeVisible();
  await expect(reviewById(id).getByText('決策狀態：edited', {exact: true})).toBeVisible();
  const displayPrefix = '目前案件欄位值：';
  const displayed = await reviewById(id).locator('p').filter({hasText: /^目前案件欄位值：/}).innerText();
  assert.deepEqual(JSON.parse(displayed.slice(displayPrefix.length)), finalValue, 'Visible current case value must match persisted edited value');
  await expect(reviewById(id).getByRole('button', {name: '修改後採用', exact: true})).toHaveCount(0);
  await expect(editor(field)).toHaveCount(0);
}
async function fixtureReview(id, field, existing, suggested) {
  // Deterministic supplemental review evidence, only in the owned synthetic DB.
  // The linkage and creating extraction come from the browser-created link/proposal.
  await db.query(`INSERT INTO ai_review_items(id,message_id,case_id,extraction_id,context_link_id,context_active,
    field,existing_value,suggested_value,source,is_conflict,status)
    SELECT $1,l.message_id,l.target_case_id,e.id,l.id,true,$2,$3::jsonb,$4::jsonb,'conflict',true,'pending'
    FROM case_message_links l JOIN LATERAL (SELECT id FROM ai_extractions
      WHERE case_message_link_id=l.id ORDER BY created_at DESC LIMIT 1) e ON true
    WHERE l.message_id='browser-source-message' AND l.target_case_id='browser-target-case' AND l.active`,
  [id, field, JSON.stringify(existing), JSON.stringify(suggested)]);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM ai_review_items WHERE id=$1', [id])).rows[0].n, 1);
}
async function targetExcept(...columns) {
  const row = (await db.query("SELECT * FROM cases WHERE id='browser-target-case'")).rows[0];
  for (const column of [...columns, 'updated_at']) delete row[column];
  return row;
}
async function origins() {
  return (await db.query(`SELECT m.id,m.case_id,c.customer_id FROM messages m JOIN cases c ON c.id=m.case_id ORDER BY m.id`)).rows;
}
let original;
try {
  fontDirectory = await mkdtemp(join(tmpdir(), 'casebee-browser-font-'));
  const fontConfig = join(fontDirectory, 'fonts.conf');
  await writeFile(fontConfig, `<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd"><fontconfig><include ignore_missing="yes">/etc/fonts/fonts.conf</include><dir>/mnt/c/Windows/Fonts</dir><cachedir>${fontDirectory}/cache</cachedir></fontconfig>`);
  browser = await chromium.launch({headless: true, env: {...environment, FONTCONFIG_FILE: fontConfig}});
  console.log('CHROMIUM_SMOKE_OK');
  // Extract only the existing maintenance URI at runtime. Never import its executable script.
  const source = await readFile(new URL('../../apps/api/src/scripts/businessVerificationReliability.ts', import.meta.url), 'utf8');
  const match = source.match(/const admin = new pg\.Client\(\{connectionString: '([^']+)'\}\)/);
  assert(match, 'Existing maintenance configuration not found');
  const maintenance = new URL(match[1]);
  secrets.push(match[1], maintenance.password, decodeURIComponent(maintenance.password));
  assert.equal(maintenance.hostname, 'localhost'); assert.equal(maintenance.port, '5432'); assert.equal(maintenance.pathname, '/postgres');
  const dockerEnv = {PATH: process.env.PATH, HOME: process.env.HOME};
  const docker = (...args) => execFileSync('docker', args, {env: dockerEnv, encoding: 'utf8'});
  const dockerContext = docker('context', 'show').trim();
  const topology = JSON.parse(docker('context', 'inspect', dockerContext));
  assert.match(topology[0].Endpoints.docker.Host, /^unix:\/\//, 'Requires local Docker daemon');
  const ids = docker('ps', '--filter', 'publish=5432', '--format', '{{.ID}}').trim().split('\n').filter(Boolean);
  assert.equal(ids.length, 1, 'Expected one local postgres port mapping');
  const info = JSON.parse(docker('inspect', '--format', '{"image":{{json .Config.Image}},"ports":{{json .NetworkSettings.Ports}},"networks":{{json .NetworkSettings.Networks}}}', ids[0]));
  assert.equal(info.image, 'postgres:16-alpine');
  assert(info.ports['5432/tcp'].some(mapping => mapping.HostPort === '5432'));
  admin = new pg.Client({connectionString: maintenance.href}); await admin.connect();
  const server = (await admin.query('SELECT current_database() AS name, inet_server_addr()::text AS host, inet_server_port() AS port')).rows[0];
  assert.equal(server.name, 'postgres'); assert.equal(server.port, 5432);
  const containerHosts = Object.values(info.networks).flatMap(network => [network.IPAddress, network.GlobalIPv6Address]).filter(Boolean);
  assert(containerHosts.includes(server.host?.replace(/^::ffff:/, '').replace(/\/(32|128)$/, '')), `SQL host ${server.host} must match local container addresses ${containerHosts.join(',')}`);
  console.log('TOPOLOGY_OK local Docker postgres:16-alpine localhost:5432 maps to SQL container host');
  await admin.query(`CREATE DATABASE "${database}"`); created = true;
  const isolated = new URL(maintenance.href); isolated.pathname = `/${database}`; secrets.push(isolated.href);
  db = new pg.Client({connectionString: isolated.href}); await db.connect();
  assert.equal((await db.query('SELECT current_database() AS name')).rows[0].name, database);
  const migrations = new URL('../../database/migrations/', import.meta.url);
  const files = (await readdir(migrations)).filter(name => /^00[1-8]_.*\.sql$/.test(name)).sort();
  assert.equal(files.length, 8);
  for (const file of files) await db.query(await readFile(new URL(file, migrations), 'utf8'));
  console.log(`ISOLATED ${database}; migrations 001-007 plus 008 for current UI verification GET schema only`);
  await db.query(`INSERT INTO platform_connections(id,platform,external_account_id) VALUES ('browser-line-connection','LINE','synthetic-browser-channel');
    INSERT INTO customers(id,name,platform,contact_handle,external_sender_id) VALUES
    ('browser-source','Browser LINE Sender','LINE','synthetic-line','synthetic-line'),
    ('browser-target','Browser Gmail Customer','Gmail','synthetic@example.invalid','synthetic@example.invalid');
    INSERT INTO cases(id,code,customer_id,customer_name,title,platform,status,project_item,quote_amount,expected_deadline,summary) VALUES
    ('browser-source-case','BROWSER-1','browser-source','Browser LINE Sender','Synthetic LINE case','LINE','潛在詢問','Source project',30000,'2027-01-10','Source-only synthetic summary'),
    ('browser-target-case','BROWSER-2','browser-target','Browser Gmail Customer','Synthetic Gmail case','Gmail','潛在詢問','Target project',10000,'2027-02-01','Target-only synthetic summary');
    INSERT INTO messages(id,platform,sender_id,sender_name,text,timestamp,thread_id,case_id) VALUES
    ('browser-source-message','LINE','synthetic-line','Browser LINE Sender','需要 3 支品牌短影音，預算 30000，2027-01-10 完成。',now(),'synthetic-line-thread','browser-source-case'),
    ('browser-target-message','Gmail','synthetic@example.invalid','Browser Gmail Customer','Synthetic target project. Budget 10000.',now()-interval '1 hour','synthetic-gmail-thread','browser-target-case');
    INSERT INTO ai_extractions(id,message_id,client_name,project_item,quote_amount,intent,case_status,summary,suggested_reply,model_name) VALUES
    ('browser-source-extraction','browser-source-message','Browser LINE Sender','Source project',30000,'Synthetic inquiry','潛在詢問','Source-only synthetic extraction','Synthetic draft, not sent','rule'),
    ('browser-target-extraction','browser-target-message','Browser Gmail Customer','Target project',10000,'Synthetic inquiry','潛在詢問','Target-only synthetic extraction','Synthetic target draft, not sent','rule');
    UPDATE customers SET connection_id='browser-line-connection' WHERE id='browser-source';
    UPDATE cases SET deliverables='[{"name":"Existing human deliverable","quantity":2,"unit":"items"}]'::jsonb,
      deliverables_source='user_confirmed' WHERE id='browser-target-case';
    UPDATE messages SET connection_id='browser-line-connection',conversation_type='user',external_conversation_id='synthetic-line',external_message_id='synthetic-browser-line-message' WHERE id='browser-source-message';`);
  original = await origins();
  const apiPort = await port(), webPort = await port();
  const apiOrigin = `http://127.0.0.1:${apiPort}`, webOrigin = `http://127.0.0.1:${webPort}`;
  const operator = {id: 'synthetic-browser-operator', token, customerIds: ['browser-source', 'browser-target'], caseIds: ['browser-source-case', 'browser-target-case'], messageIds: ['browser-source-message', 'browser-target-message']};
  const api = child(['--import', 'tsx', fileURLToPath(new URL('../../apps/api/src/server.ts', import.meta.url))], {...environment,
    DATABASE_URL: isolated.href, CASEBEE_TEST_MODE: 'true', CASEBEE_TEST_DATABASE_ID: database, API_PORT: String(apiPort), FRONTEND_URL: webOrigin,
    CROSS_PLATFORM_LINK_OPERATORS: JSON.stringify([operator])});
  await ready(api, `Casebee API listening on http://localhost:${apiPort}`);
  const web = child([fileURLToPath(new URL('./linking-web.mjs', import.meta.url))], {...environment, ACCEPTANCE_API_ORIGIN: apiOrigin, ACCEPTANCE_WEB_PORT: String(webPort)});
  await ready(web, 'ACCEPTANCE_VITE_READY');
  context = await browser.newContext({viewport: {width: 1440, height: 1000}, serviceWorkers: 'block'});
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    return [apiOrigin, webOrigin].includes(url.origin) ? route.continue() : route.abort('blockedbyclient');
  });
  await context.routeWebSocket('**/*', socket => {
    const url = new URL(socket.url());
    url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:';
    if ([apiOrigin, webOrigin].includes(url.origin)) socket.connectToServer();
    else socket.close();
  });
  page = await context.newPage(); page.setDefaultTimeout(12000);
  page.on('request', request => {if (request.method() === 'POST' && /\/api\/linking\/reviews\/[^/]+\/resolve$/.test(request.url())) resolveRequests++;});
  page.on('dialog', dialog => dialog.accept());
  await mkdir(outputDir, {recursive: true});
  for (const file of await readdir(outputDir)) if (/^(?:\d\d-|failure-).*\.png$/.test(file)) await unlink(new URL(file, outputDir));
  await page.goto(webOrigin); await nav('訊息整合');
  await expect(page.locator('.message-thread-card--active')).toContainText('Browser LINE Sender');
  await test('1 Customer identity create and undo across LINE/Gmail', async () => {
    await nav('客戶管理');
    await page.locator('.customer-card').filter({hasText: 'Browser Gmail Customer'}).click();
    await load();
    await panel().getByLabel('實際來源訊息').selectOption('browser-source-message');
    await assertModalLayout('Desktop Customer source selected, long options');
    await clickSaved(panel().getByRole('button', {name: '確認身分連結', exact: true}));
    const link = (await db.query('SELECT * FROM customer_identity_links')).rows[0];
    assert.equal(link.active, true); assert.equal(link.original_customer_id, 'browser-source'); assert.equal(link.target_customer_id, 'browser-target');
    await assertModalLayout('Desktop Customer identity active and history');
    await screenshot('01-identity-created', page.locator('.case-modal__panel'));
    await page.setViewportSize({width: 390, height: 844});
    await assertModalLayout('Mobile Customer source selected, identity active and history');
    await screenshot('01-identity-created-mobile', page.locator('.case-modal__panel'));
    await page.setViewportSize({width: 1440, height: 1000});
    await clickSaved(panel().getByRole('button', {name: '解除身分連結', exact: true}));
    assert.equal((await db.query('SELECT active FROM customer_identity_links WHERE id=$1', [link.id])).rows[0].active, false);
    assert.deepEqual(await origins(), original);
    assert.deepEqual((await db.query("SELECT action FROM cross_platform_link_history WHERE identity_link_id=$1 ORDER BY created_at", [link.id])).rows.map(r => r.action), ['linked', 'unlinked']);
    evidence.push('Identity created LINE -> Gmail, then revoked; SQL confirmed original/target IDs, active=false and linked/unlinked audit history.');
    await assertModalLayout('Desktop Customer identity revoked and history');
    await screenshot('02-identity-undone', page.locator('.case-modal__panel'));
    await page.getByRole('button', {name: '關閉客戶詳情', exact: true}).last().click();
  });
  await test('2 Message attach preserves original case and customer', async () => {
    await nav('訊息整合'); await load();
    await panel().getByLabel('附加目標案件').selectOption('browser-target-case');
    await clickSaved(panel().getByRole('button', {name: '確認案件連結', exact: true}));
    const link = (await db.query('SELECT * FROM case_message_links')).rows[0];
    assert.equal(link.active, true); assert.equal(link.original_case_id, 'browser-source-case'); assert.equal(link.target_case_id, 'browser-target-case');
    assert.deepEqual(await origins(), original);
    evidence.push('Message attached to target BROWSER-2 while messages.case_id remained BROWSER-1 and both cases.customer_id values remained original.');
    await screenshot('03-message-attached', panel());
  });
  await test('3 Linked Review apply, keep, and real edited decisions on desktop/mobile', async () => {
    const canonical = await snapshot(['customers', 'messages', 'platform_connections']);
    const originalCase = (await db.query("SELECT to_jsonb(c) AS row FROM cases c WHERE id='browser-source-case'")).rows;
    const protectedDeliverables = (await db.query("SELECT deliverables,deliverables_source FROM cases WHERE id='browser-target-case'")).rows[0];
    await clickSaved(panel().getByRole('button', {name: '提出佐證供審核', exact: true}));
    await expect(row('quoteAmount')).toBeVisible();
    await nav('案件看板');
    await page.locator('.case-card').filter({hasText: 'BROWSER-2'}).getByRole('button', {name: '檢視案件', exact: true}).click();
    await load();
    await panel().getByLabel('實際來源訊息').selectOption('browser-source-message');
    await expect(row('quoteAmount')).toBeVisible();
    await expect(panel().locator('pre')).not.toHaveCount(0);
    await assertModalLayout('Desktop Case source selected, linked reviews and history');
    await screenshot('04-linked-reviews-desktop', row('quoteAmount'));
    await page.setViewportSize({width: 390, height: 844});
    await assertModalLayout('Mobile Case source selected, linked reviews and history');
    await screenshot('04-linked-reviews-mobile', row('quoteAmount'));
    await page.setViewportSize({width: 1440, height: 1000});
    await nav('訊息整合'); await load();
    assert.equal((await db.query("SELECT quote_amount FROM cases WHERE id='browser-target-case'")).rows[0].quote_amount, 10000);
    await clickSaved(row('quoteAmount').getByRole('button', {name: '採用建議值', exact: true}));
    assert.equal((await db.query("SELECT quote_amount FROM cases WHERE id='browser-target-case'")).rows[0].quote_amount, 30000);
    await expect(row('projectItem')).toBeVisible();
    await clickSaved(row('projectItem').getByRole('button', {name: '保留既有值', exact: true}));
    assert.equal((await db.query("SELECT project_item FROM cases WHERE id='browser-target-case'")).rows[0].project_item, 'Target project');
    await screenshot('04-linked-review-apply-keep', panel());
    assert.deepEqual((await db.query("SELECT deliverables,deliverables_source FROM cases WHERE id='browser-target-case'")).rows[0], protectedDeliverables);
    // Retain the real apply decision above, then use explicit synthetic supplemental evidence
    // to exercise editing the same numeric field without altering the source message text.
    const quoteId = 'browser-quote-edit';
    await fixtureReview(quoteId, 'quoteAmount', 30000, 31000);
    await nav('案件看板');
    await page.locator('.case-card').filter({hasText: 'BROWSER-2'}).getByRole('button', {name: '檢視案件', exact: true}).click();
    await load(); await panel().getByLabel('實際來源訊息').selectOption('browser-source-message');
    const beforeQuote = await targetExcept('quote_amount');
    await openEdit(quoteId, 'quoteAmount', '31999');
    await noEditMutation(async () => {
      await panel().getByRole('button', {name: '取消修改', exact: true}).click();
      await expect(editor('quoteAmount')).toHaveCount(0);
    });
    await openEdit(quoteId, 'quoteAmount', '32000');
    for (const invalid of ['-1', '1.5', '9007199254740992']) await invalidEdit('quoteAmount', invalid);
    await editor('quoteAmount').fill('32000');
    await assertModalLayout('Desktop linked quote edit form');
    await screenshot('05-edit-quote-desktop-form', editor('quoteAmount'));
    await submitEdit(quoteId, {double: true});
    await assertEdited(quoteId, 'quoteAmount', 'quote_amount', 32000, 30000, 31000);
    await expect(reviewById(quoteId)).toContainText('32000');
    assert.deepEqual(await targetExcept('quote_amount'), beforeQuote, 'Quote edit must preserve other human-confirmed fields');
    assert.deepEqual((await db.query("SELECT deliverables,deliverables_source FROM cases WHERE id='browser-target-case'")).rows[0], protectedDeliverables);
    await assertModalLayout('Desktop linked quote edited state');
    await screenshot('05-edit-quote-desktop-saved', reviewById(quoteId));

    const delivery = (await db.query("SELECT * FROM ai_review_items WHERE field='deliverables' AND context_link_id IS NOT NULL AND status='pending'")).rows[0];
    assert(delivery, 'Real linked proposal must produce deliverables review');
    const finalDeliverables = [{name: 'Browser manually confirmed artwork', quantity: 4, unit: 'pieces'}, {name: 'Browser source files', quantity: 1, unit: 'set'}];
    const beforeDelivery = await targetExcept('deliverables', 'deliverables_source');
    await page.setViewportSize({width: 390, height: 844});
    await openEdit(delivery.id, 'deliverables', JSON.stringify(finalDeliverables));
    for (const invalid of ['{broken JSON', '[{"name":""}]', '{"name":"not an array"}']) await invalidEdit('deliverables', invalid);
    await editor('deliverables').fill(JSON.stringify(finalDeliverables));
    await assertModalLayout('Mobile structured deliverables edit form');
    await screenshot('05-edit-deliverables-mobile-form', editor('deliverables'));
    await submitEdit(delivery.id, {double: true});
    await assertEdited(delivery.id, 'deliverables', 'deliverables', finalDeliverables, delivery.existing_value, delivery.suggested_value);
    assert.equal((await db.query("SELECT deliverables_source FROM cases WHERE id='browser-target-case'")).rows[0].deliverables_source, 'user_confirmed');
    assert.deepEqual(await targetExcept('deliverables', 'deliverables_source'), beforeDelivery, 'Deliverables edit must preserve all other confirmed fields');
    await expect(reviewById(delivery.id)).toContainText('Browser manually confirmed artwork');
    await assertModalLayout('Mobile structured deliverables edited state');
    await screenshot('05-edit-deliverables-mobile-saved', reviewById(delivery.id));
    await page.setViewportSize({width: 1440, height: 1000});
    assert.deepEqual(await snapshot(['customers', 'messages', 'platform_connections']), canonical);
    assert.deepEqual((await db.query("SELECT to_jsonb(c) AS row FROM cases c WHERE id='browser-source-case'")).rows, originalCase);
    assert.deepEqual((await db.query('SELECT action FROM ai_review_history ORDER BY created_at')).rows.map(r => r.action), ['apply', 'keep', 'edit', 'edit']);
    editedUiVerified = true;
    evidence.push('Actual linked Review UI: quote apply 10000 -> 30000, projectItem keep retained Target project, desktop quote edit saved 32000, mobile JSON deliverables edit saved the exact typed two-item array with deliverables_source=user_confirmed. Both edited reviews have status=edited and exactly one action=edit audit with actor/previous/suggested/final verified. Invalid negative/fractional/unsafe quotes and malformed/invalid deliverables caused no resolve request or DB mutation; cancel caused none; physical double-submit produced exactly one request/history. Other confirmed fields, the source case, complete Customer/Message/connection records and canonical ownership remained unchanged.');
    await page.getByRole('button', {name: '關閉案件詳情', exact: true}).last().click();
  });
  await test('4 Stale linked Review real 409, visible reason, reload and recover', async () => {
    await nav('訊息整合'); await load();
    await expect(row('expectedDeadline')).toBeVisible();
    const suggestion = (await db.query("SELECT suggested_value FROM ai_review_items WHERE field='expectedDeadline' AND context_link_id IS NOT NULL AND status='pending'")).rows[0].suggested_value;
    // A second actor changes ONLY the owned synthetic target while the old suggestion stays on screen.
    await db.query("UPDATE cases SET expected_deadline='2027-03-01',updated_at=now() WHERE id='browser-target-case'");
    const response = page.waitForResponse(r => /\/api\/linking\/reviews\/.*\/resolve$/.test(r.url()) && r.request().method() === 'POST');
    await row('expectedDeadline').getByRole('button', {name: '採用建議值', exact: true}).click();
    assert.equal((await response).status(), 409);
    await expect(panel().getByRole('status')).toContainText('Case field changed since review was created; reload before deciding');
    assert.equal((await db.query("SELECT expected_deadline FROM cases WHERE id='browser-target-case'")).rows[0].expected_deadline, '2027-03-01');
    await screenshot('06-stale-409-visible', panel());
    await panel().getByRole('button', {name: '載入授權資料', exact: true}).click();
    await expect(panel().getByRole('status')).toHaveText('已載入授權資料。');
    await expect(row('expectedDeadline').getByRole('button', {name: '採用建議值', exact: true})).toBeDisabled();
    await clickSaved(panel().getByRole('button', {name: '提出佐證供審核', exact: true}));
    await clickSaved(row('expectedDeadline').getByRole('button', {name: '採用建議值', exact: true}));
    assert.equal((await db.query("SELECT expected_deadline FROM cases WHERE id='browser-target-case'")).rows[0].expected_deadline, suggestion);
    evidence.push(`Stale deadline click returned real HTTP 409 and visible reason: Case field changed since review was created; reload before deciding. Concurrent value 2027-03-01 survived rejection. Reload disabled stale apply; explicit re-proposal rebased it, then apply saved extracted suggestion ${suggestion}.`);
    await screenshot('07-stale-recovered', panel());
    await nav('案件看板');
    await page.locator('.case-card').filter({hasText: 'BROWSER-2'}).getByRole('button', {name: '檢視案件', exact: true}).click();
    await load(); await panel().getByLabel('實際來源訊息').selectOption('browser-source-message');
    await expect(panel().locator('pre').filter({hasText: 'previousBaseline'})).not.toHaveCount(0);
    await assertModalLayout('Desktop Case rebase history JSON and remaining linked review');
    await screenshot('07-history-desktop', panel().locator('pre').filter({hasText: 'previousBaseline'}));
    await page.setViewportSize({width: 390, height: 844});
    await assertModalLayout('Mobile Case rebase history JSON and remaining linked review');
    await screenshot('07-history-mobile', panel().locator('pre').filter({hasText: 'previousBaseline'}));
    await page.setViewportSize({width: 1440, height: 1000});

    const unchangedConfirmed = await targetExcept('next_action');
    const initialNext = (await db.query("SELECT next_action FROM cases WHERE id='browser-target-case'")).rows[0].next_action;
    const baselineId = 'browser-stale-edit-baseline';
    const baselineSuggestion = 'Synthetic scalar baseline suggestion';
    await fixtureReview(baselineId, 'nextAction', initialNext, baselineSuggestion);
    await load(); await openEdit(baselineId, 'nextAction', 'Must not overwrite concurrent actor');
    await db.query("UPDATE cases SET next_action='Synthetic concurrent scalar value',updated_at=now() WHERE id='browser-target-case'");
    const beforeBaselineReject = await snapshot();
    await submitEdit(baselineId, {status: 409});
    await expect(panel().getByRole('status')).toContainText('Case field changed since review was created; reload before deciding');
    assert.deepEqual(await snapshot(), beforeBaselineReject, 'Baseline 409 must not change field, review or history');
    await screenshot('06-edit-baseline-409', panel());
    await load();
    await expect(reviewById(baselineId).getByRole('button', {name: '修改後採用', exact: true})).toBeDisabled();
    // Explicit synthetic second-actor rebase, distinct from the real propose/rebase already
    // exercised above. Only baseline/version state is staged; recovery submits through UI.
    await db.query(`UPDATE ai_review_items SET existing_value='"Synthetic concurrent scalar value"'::jsonb WHERE id=$1`, [baselineId]);
    await db.query("UPDATE case_message_links SET version=version+1 WHERE message_id='browser-source-message' AND target_case_id='browser-target-case'");
    await load();
    const baselineFinal = 'Browser scalar edit after baseline reload';
    await openEdit(baselineId, 'nextAction', baselineFinal); await submitEdit(baselineId);
    await assertEdited(baselineId, 'nextAction', 'next_action', baselineFinal, 'Synthetic concurrent scalar value', baselineSuggestion);
    await screenshot('07-edit-baseline-recovered', reviewById(baselineId));

    const versionId = 'browser-stale-edit-version';
    const versionSuggestion = 'Synthetic link-version suggestion';
    await fixtureReview(versionId, 'nextAction', baselineFinal, versionSuggestion);
    await load(); await openEdit(versionId, 'nextAction', 'Must not use an old link version');
    await db.query("UPDATE case_message_links SET version=version+1 WHERE message_id='browser-source-message' AND target_case_id='browser-target-case'");
    const beforeVersionReject = await snapshot();
    await submitEdit(versionId, {status: 409});
    await expect(panel().getByRole('status')).toContainText('Link changed; reload before submitting information');
    assert.deepEqual(await snapshot(), beforeVersionReject, 'Version 409 must not change field, review or history');
    await screenshot('06-edit-link-version-409', panel());
    await load();
    const versionFinal = 'Browser scalar edit after version reload';
    await openEdit(versionId, 'nextAction', versionFinal); await submitEdit(versionId);
    await assertEdited(versionId, 'nextAction', 'next_action', versionFinal, baselineFinal, versionSuggestion);
    assert.deepEqual(await targetExcept('next_action'), unchangedConfirmed, 'Stale scalar edit tests must preserve other confirmed fields');
    assert.deepEqual(await origins(), original);
    await screenshot('07-edit-link-version-recovered', reviewById(versionId));
    evidence.push('Edited scalar stale guards: after opening each real editor, synthetic second-actor SQL changed (a) the case baseline and (b) the link version. Both actual UI submissions returned real HTTP409 with the specific visible reason; complete Case/Review/history snapshots stayed unchanged on rejection, with zero edit audit rows for each rejected review. Reload plus explicit synthetic baseline/version rebase (baseline scenario), or reload alone (version scenario), enabled real UI recovery; each final edited decision has exactly one correct operator audit. The preceding apply-stale scenario still uses the real UI propose/rebase path.');
  });
  await test('5 Fast Customer and Case switching rejects controlled delayed old responses', async () => {
    const switchId = 'browser-switch-edit';
    const switchPrevious = (await db.query("SELECT next_action FROM cases WHERE id='browser-target-case'")).rows[0].next_action;
    await fixtureReview(switchId, 'nextAction', switchPrevious, 'Synthetic switching suggestion');
    await nav('案件看板');
    await page.locator('.case-card').filter({hasText: 'BROWSER-2'}).getByRole('button', {name: '檢視案件', exact: true}).click();
    await load(); await openEdit(switchId, 'nextAction', 'Discard on token change');
    await noEditMutation(async () => {
      await panel().getByLabel('操作人員權杖').fill(`${token}-changed`);
      await expect(editor('nextAction')).toHaveCount(0);
    });
    await load(); await openEdit(switchId, 'nextAction', 'Discard on context reload');
    await noEditMutation(async () => {
      await panel().getByRole('button', {name: '載入授權資料', exact: true}).click();
      await expect(panel().getByRole('status')).toHaveText('已載入授權資料。');
      await expect(editor('nextAction')).toHaveCount(0);
    });
    await openEdit(switchId, 'nextAction', 'Discard on selection change');
    await noEditMutation(async () => {
      await page.locator('.case-modal__close').click();
      await page.locator('.case-card').filter({hasText: 'BROWSER-1'}).getByRole('button', {name: '檢視案件', exact: true}).click();
      await expect(panel().getByLabel('操作人員權杖')).toHaveValue('');
      await expect(editor('nextAction')).toHaveCount(0);
    });
    await nav('案件看板');
    await page.locator('.case-card').filter({hasText: 'BROWSER-2'}).getByRole('button', {name: '檢視案件', exact: true}).click();
    await load(); await openEdit(switchId, 'nextAction', 'Browser delayed edit saved');
    let releaseEdit, editEntered;
    const editGate = new Promise(resolve => {releaseEdit = resolve;});
    const editStarted = new Promise(resolve => {editEntered = resolve;});
    const editPattern = `${apiOrigin}/api/linking/reviews/${switchId}/resolve`;
    const editHandler = async route => {const response = await route.fetch(); editEntered(); await editGate; await route.fulfill({response}).catch(() => {});};
    await page.route(editPattern, editHandler);
    try {
      const response = page.waitForResponse(resolveResponse);
      const count = resolveRequests;
      await panel().getByRole('button', {name: '送出修改', exact: true}).click();
      await Promise.race([editStarted, delay(10000).then(() => {throw new Error('Delayed edit response was not reached');})]);
      await page.locator('.case-modal__close').click();
      await page.locator('.case-card').filter({hasText: 'BROWSER-1'}).getByRole('button', {name: '檢視案件', exact: true}).click();
      await expect(page.locator('.case-modal__header h2')).toHaveText('Browser LINE Sender');
      releaseEdit(); assert.equal((await response).status(), 200); await delay(700);
      assert.equal(resolveRequests - count, 1);
      await expect(panel().getByLabel('操作人員權杖')).toHaveValue('');
      await expect(panel().getByRole('status')).toHaveCount(0);
      await expect(editor('nextAction')).toHaveCount(0);
      await expect(page.locator('.case-modal__body')).not.toContainText('Browser delayed edit saved');
      const history = (await db.query('SELECT action,actor,previous_value,suggested_value,final_value FROM ai_review_history WHERE review_item_id=$1', [switchId])).rows;
      assert.deepEqual(history, [{action: 'edit', actor: 'synthetic-browser-operator', previous_value: switchPrevious,
        suggested_value: 'Synthetic switching suggestion', final_value: 'Browser delayed edit saved'}]);
      assert.equal((await db.query("SELECT quote_amount FROM cases WHERE id='browser-target-case'")).rows[0].quote_amount, 32000);
      await screenshot('08-edit-response-after-selection-switch', page.locator('.case-modal__panel'));
    } finally {releaseEdit(); await page.unroute(editPattern, editHandler);}
    for (const kind of ['customers', 'cases']) {
      await nav(kind === 'customers' ? '客戶管理' : '案件看板');
      const sourceId = kind === 'customers' ? 'browser-source' : 'browser-source-case';
      let release, entered;
      const gate = new Promise(resolve => {release = resolve;});
      const started = new Promise(resolve => {entered = resolve;});
      const pattern = `${apiOrigin}/api/${kind}/${sourceId}/details`;
      const handler = async route => {const response = await route.fetch(); entered(); await gate; await route.fulfill({response}).catch(() => {});};
      await page.route(pattern, handler);
      try {
        if (kind === 'customers') await page.locator('.customer-card').filter({hasText: 'Browser LINE Sender'}).click();
        else await page.locator('.case-card').filter({hasText: 'BROWSER-1'}).getByRole('button', {name: '檢視案件', exact: true}).click();
        await Promise.race([started, delay(10000).then(() => {throw new Error('Delay route was not reached');})]);
        await page.getByRole('button', {name: kind === 'customers' ? '關閉客戶詳情' : '關閉案件詳情', exact: true}).last().click();
        if (kind === 'customers') await page.locator('.customer-card').filter({hasText: 'Browser Gmail Customer'}).click();
        else await page.locator('.case-card').filter({hasText: 'BROWSER-2'}).getByRole('button', {name: '檢視案件', exact: true}).click();
        await expect(page.locator('.case-modal__header h2')).toHaveText('Browser Gmail Customer');
        await expect(panel().getByLabel('操作人員權杖')).toBeVisible();
        await load();
        release(); await delay(700);
        await expect(page.locator('.case-modal__header h2')).toHaveText('Browser Gmail Customer');
        await expect(page.locator('.case-modal__body')).not.toContainText('Source-only synthetic summary');
        if (kind === 'cases') await expect(page.getByLabel('預算 / 報價金額', {exact: true})).toHaveValue('32000');
        await screenshot(`08-fast-${kind}-switch`, page.locator('.case-modal__panel'));
        await page.getByRole('button', {name: kind === 'customers' ? '關閉客戶詳情' : '關閉案件詳情', exact: true}).last().click();
      } finally {release(); await page.unroute(pattern, handler);}
      let releaseContext, contextEntered;
      const contextGate = new Promise(resolve => {releaseContext = resolve;});
      const contextStarted = new Promise(resolve => {contextEntered = resolve;});
      const contextPattern = `${apiOrigin}/api/linking/context`;
      const contextHandler = async route => {const response = await route.fetch(); contextEntered(); await contextGate; await route.fulfill({response}).catch(() => {});};
      // Begin an authorized load for one selection, then switch before it can resolve.
      if (kind === 'customers') await page.locator('.customer-card').filter({hasText: 'Browser Gmail Customer'}).click();
      else await page.locator('.case-card').filter({hasText: 'BROWSER-2'}).getByRole('button', {name: '檢視案件', exact: true}).click();
      await panel().getByLabel('操作人員權杖').fill(token);
      await page.route(contextPattern, contextHandler);
      try {
        await panel().getByRole('button', {name: '載入授權資料', exact: true}).click();
        await Promise.race([contextStarted, delay(10000).then(() => {throw new Error('Delayed authorization route was not reached');})]);
        await page.locator('.case-modal__close').click();
        if (kind === 'customers') await page.locator('.customer-card').filter({hasText: 'Browser LINE Sender'}).click();
        else await page.locator('.case-card').filter({hasText: 'BROWSER-1'}).getByRole('button', {name: '檢視案件', exact: true}).click();
        await expect(page.locator('.case-modal__header h2')).toHaveText('Browser LINE Sender');
        releaseContext(); await delay(700);
        await expect(panel().getByLabel('操作人員權杖')).toHaveValue('');
        await expect(panel()).not.toContainText('synthetic-browser-operator');
        await expect(panel().getByRole('status')).toHaveCount(0);
        await expect(panel().getByRole('button', {name: '載入授權資料', exact: true})).toBeDisabled();
        await screenshot(`08-pending-link-context-${kind}`, page.locator('.case-modal__panel'));
        await page.locator('.case-modal__close').click();
      } finally {releaseContext(); await page.unroute(contextPattern, contextHandler);}
    }
    evidence.push('Editing reset on token change, explicit context reload and Case selection change without resolve requests/writes. A successful edit response was held while switching to the source Case; releasing it did not render target notice/context/form/data into the source, while the authorized target edit had one correct audit. Existing delayed Customer/Case details and linking-context tests also passed: stale responses did not replace the active header/body/quote or restore a token/context/status.');
  });
  await test('6 Messages Customers Case Detail Kanban navigation and operations, desktop/mobile', async () => {
    await nav('案件看板');
    await page.locator('.case-card').filter({hasText: 'BROWSER-2'}).getByRole('button', {name: '檢視案件', exact: true}).click();
    await page.locator('.detail-edit-section select').selectOption('進行中');
    await page.getByRole('button', {name: '儲存案件資料', exact: true}).click();
    await expect.poll(async () => (await db.query("SELECT status FROM cases WHERE id='browser-target-case'")).rows[0].status).toBe('進行中');
    await page.getByRole('button', {name: '查看客戶資料', exact: true}).click();
    await expect(page.locator('.case-modal__header h2')).toHaveText('Browser Gmail Customer');
    await page.getByRole('button', {name: '查看相關訊息', exact: true}).click();
    await expect(page.locator('.message-thread-card--active')).toContainText('Browser Gmail Customer');
    await page.getByRole('button', {name: '標記為已回覆', exact: true}).click();
    await expect.poll(async () => (await db.query("SELECT reply_status FROM messages WHERE id='browser-target-message'")).rows[0].reply_status).toBe('replied');
    await screenshot('09-messages-desktop');
    await page.setViewportSize({width: 390, height: 844});
    await nav('客戶管理');
    await page.locator('.customer-card').filter({hasText: 'Browser Gmail Customer'}).click();
    await expect(page.locator('.case-modal__header h2')).toHaveText('Browser Gmail Customer');
    await load(); await panel().getByLabel('實際來源訊息').selectOption('browser-source-message');
    await assertModalLayout('Mobile Customer long source selected, revoked identity and history');
    await screenshot('10-customer-mobile', panel().getByLabel('實際來源訊息'));
    await page.getByRole('button', {name: '查看案件看板', exact: true}).click();
    await expect(page.locator('.case-modal__header h2')).toHaveText('Browser Gmail Customer');
    await load(); await panel().getByLabel('實際來源訊息').selectOption('browser-source-message');
    await assertModalLayout('Mobile Case long source selected, reviews and history after navigation');
    await screenshot('11-case-detail-mobile', panel().getByLabel('實際來源訊息'));
    assert.deepEqual(await origins(), original);
    evidence.push('Navigated Kanban -> Case Detail -> Customer -> Messages; browser actions persisted target status=進行中 and reply_status=replied. Mobile Customer -> Case Detail navigation succeeded.');
  });
} catch (error) {
  results.push({name: 'Setup', status: 'FAIL', reason: redact(error.message)});
  console.log(`SETUP_FAIL ${redact(error.message)}`);
  if (page) await screenshot('failure-setup').catch(() => {});
} finally {
  await context?.close(); await browser?.close();
  if (fontDirectory) await rm(fontDirectory, {recursive: true, force: true});
  for (const item of children.reverse()) await stop(item);
  await db?.end();
  if (created) {
    await admin.query(`DROP DATABASE "${database}" WITH (FORCE)`);
    assert.equal((await admin.query('SELECT 1 FROM pg_database WHERE datname=$1', [database])).rowCount, 0);
    cleanup = 'Browser closed; owned API/Vite exited; owned database dropped and absence verified.';
    console.log(`CLEANUP_OK ${database} absent; owned children exited`);
  } else cleanup = 'No database created; browser closed; owned children stopped.';
  await admin?.end();
  const after = await worktree();
  const unchanged = JSON.stringify(after) === JSON.stringify(baseline);
  console.log(`UNRELATED_WORKTREE_${unchanged ? 'UNCHANGED' : 'CHANGED_EXTERNALLY'}`);
  await mkdir(outputDir, {recursive: true});
  const report = `# Linking Browser Acceptance

Run timestamp: ${new Date().toISOString()}

## Execution

Actual Playwright Chromium, real API and Vite frontend on random loopback ports. Synthetic fixtures only. New isolated database: \`${database}\`. Before writes: local Unix Docker daemon, postgres:16-alpine host port 5432 matched SQL container address; current_database asserted. Existing maintenance configuration extracted in memory, never imported, printed or persisted. No real .env read.

Migrations 001-007 plus existing 008 only for the current UI's automatic verification GET schema. No business verification requested. No backend suites, typecheck, build, installs or live integrations run.

Explicit child environments, dotenv disabled, rule AI, unconfigured registry, blank credentials, Gmail/LINE schedulers disabled, forced loopback listeners, nonlocal sockets/fetch blocked. Vite configFile:false/envFile:false. Browser HTTP/WebSocket traffic permits only the two owned origins. No traces/video/HTML/HAR/network archives. Password inputs masked; child logs redacted before error output.

Supplemental deterministic pending reviews for quote/scalar edits are SQL fixtures tied to the browser-created link and real proposal extraction. Source Message contents are never rewritten to obtain another suggestion. Stale edit tests stage concurrent baseline/version changes only in this owned DB; all tested decisions, including recovery, submit through the actual UI. The original stale apply test still exercises real UI proposal/rebase.

## Results

| User Flow | Result |
|---|---|
${results.map(item => `| ${item.name} | **${item.status}**${item.reason ? `: ${item.reason.replaceAll('\n', ' ').replaceAll('|', '\\|')}` : ''} |`).join('\n')}

${results.length === 6 && results.every(item => item.status === 'PASS') && editedUiVerified ? 'All six actual user flows passed, including real linked-review edited decisions, not a manual Case Detail proxy.' : 'Acceptance is not complete: only the observed results above are claimed. No edited-decision pass is inferred from Case Detail editing.'}

## Edited Decisions

${editedUiVerified ? 'Desktop quote and mobile structured deliverables edits were verified through the linked-review editor with persisted status=edited, exactly one action=edit operator audit each, and correct previous/suggested/final values. Invalid input/cancel made no resolve request or DB mutation; double-submit produced one request and one history row. Other confirmed fields and canonical Customer/Message/platform/ownership records were preserved.' : 'Desktop/mobile edited-decision assertions did not all complete successfully. See actual failures; no full edit acceptance is claimed.'}

## Observed Evidence

${evidence.map(item => `- ${item}`).join('\n')}

## Layout Regression

Main owns the scoped linking-panel/editor app changes; this runner does not edit production files. Historical pre-fix mobile modal body measured clientWidth=368, scrollWidth=1407. Actual current measurements follow as clientWidth/scrollWidth in CSS pixels.

LAYOUT_TABLE

Assertions allow at most 1px rounding. Modal body, panel, cards, history articles and JSON pre scroll widths are checked. Each input/textarea/select/button, including disabled controls, is scrolled into view and must fit the panel/modal/browser viewport intersection in both axes. Native select popup rendering is not asserted.

${results.some(item => item.status === 'FAIL') ? 'One or more assertions failed; use failure screenshots and results, not a clean visual-acceptance claim.' : 'All exercised layout and control-boundary assertions passed.'}

Existing Windows fonts are exposed through an owned temporary Fontconfig configuration deleted during cleanup. No font/system package installed. Screenshots preserve actual viewport and nested-scroll clipping.

## Screenshots

${shots.map(path => `- [${path.split('/').at(-1)}](${path.replace(/^docs\//, '')})`).join('\n')}

## Cleanup

${cleanup}

Pre-existing worktree content ${unchanged ? 'unchanged (status and SHA-256 compared)' : 'changed during the run; this runner did not edit existing app files'}. No commit/push/deploy/broad process kill or application DB access.

## Rerun

\`node --import ./tests/browser/linking-guard.mjs tests/browser/linking-acceptance.mjs\`

Equivalent root alias: \`npm run test:browser:links\`. This run used the direct Node command. Requires existing installed Chromium, local Docker PostgreSQL and existing maintenance configuration. The runner does not edit package files.
`;
  const layoutTable = layouts.map(item => `| ${item.label} | ${item.viewport} | ${item.body.width}/${item.body.content} | ${item.panel.width}/${item.panel.content} | ${item.controls} | ${item.reviews}/${item.historyBlocks} |`).join('\n');
  await writeFile(new URL('../../docs/27-linking-browser-acceptance.md', import.meta.url), report.replace('LAYOUT_TABLE',
    `| State | Viewport Width | Modal Body | Link Panel | Controls Checked | Review/History JSON Blocks |\n|---|---|---|---|---|---|\n${layoutTable}`));
  if (results.some(r => r.status === 'FAIL')) process.exitCode = 1;
}
