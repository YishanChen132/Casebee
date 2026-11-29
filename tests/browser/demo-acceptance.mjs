import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {chromium, expect} from '@playwright/test';

const root = new URL('../../', import.meta.url);
const port = 4700 + Math.floor(Math.random() * 200);
const origin = `http://127.0.0.1:${port}`;
const requests = [];
let server;
let browser;

function startServer() {
  server = spawn('npm', ['run', 'preview', '--workspace', '@casebee/web', '--', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], {cwd: root, stdio: ['ignore', 'pipe', 'pipe'], detached: true});
  return new Promise((resolve, reject) => {
    const onData = (chunk) => {
      const text = chunk.toString();
      if (text.includes('Local:')) resolve();
    };
    server.stdout.on('data', onData);
    server.stderr.on('data', (chunk) => {
      if (chunk.toString().includes('error when starting')) reject(new Error(chunk.toString()));
    });
    server.once('error', reject);
  });
}

async function main() {
  await startServer();
  browser = await chromium.launch({headless: true});
  const context = await browser.newContext();
  const page = await context.newPage();
  page.on('dialog', (dialog) => void dialog.accept());
  page.on('request', (request) => requests.push(request.url()));

  await page.goto(origin, {waitUntil: 'networkidle'});
  await expect(page.getByText('公開互動式 Demo', {exact: false})).toBeVisible();
  await expect(page.locator('.metric-card').first()).toContainText('3');

  await page.getByRole('button', {name: '訊息整合', exact: true}).click();
  await expect(page.getByText('晴天行銷工作室', {exact: true}).first()).toBeVisible();
  await page.getByRole('button', {name: /補充一下，品牌素材/}).click();
  await expect(page.locator('.cross-platform-link-panel')).toContainText('公開 Demo 使用合成連結資料');
  await expect(page.locator('.cross-platform-link-panel')).toContainText('demo-case-sunny-reels');

  const linkPanel = page.locator('.cross-platform-link-panel');
  await expect(linkPanel).toContainText('目前案件欄位值：["品牌素材"]');
  await linkPanel.getByLabel('附加目標客戶').selectOption('demo-customer-sunny-gmail');
  await linkPanel.getByRole('button', {name: '確認身分連結'}).click();
  await expect(linkPanel).toContainText('生效中 / demo-identity-link');
  await linkPanel.getByRole('button', {name: '解除身分連結'}).click();
  await expect(linkPanel).toContainText('已解除 / demo-identity-link');
  await linkPanel.getByRole('button', {name: '採用建議值'}).click();
  await expect(linkPanel).toContainText('目前案件欄位值：["品牌素材","產品照片"]');

  await page.getByRole('button', {name: '案件看板', exact: true}).click();
  const sunnyCard = page.locator('.case-card').filter({hasText: '晴天行銷工作室'}).first();
  await sunnyCard.getByRole('button', {name: '檢視案件', exact: true}).click();
  const modal = page.locator('.case-modal');
  await expect(modal).toContainText('Reels 影片企劃與製作');
  await modal.locator('.detail-edit-section select').first().selectOption('進行中');
  await modal.getByRole('button', {name: '儲存案件資料', exact: true}).click();
  await expect(modal.locator('.detail-section--hero')).toContainText('進行中');

  const secondPage = await context.newPage();
  await secondPage.goto(origin, {waitUntil: 'networkidle'});
  await secondPage.getByRole('button', {name: '案件看板', exact: true}).click();
  await secondPage.locator('.case-card').filter({hasText: '晴天行銷工作室'}).first().getByRole('button', {name: '檢視案件', exact: true}).click();
  await expect(secondPage.locator('.case-modal')).toContainText('已報價');

  await page.reload({waitUntil: 'networkidle'});
  await page.getByRole('button', {name: '案件看板', exact: true}).click();
  await page.locator('.case-card').filter({hasText: '晴天行銷工作室'}).first().getByRole('button', {name: '檢視案件', exact: true}).click();
  await expect(page.locator('.case-modal')).toContainText('已報價');

  const forbidden = requests.filter((url) => /\/api(?:\/|$)|localhost:4000|googleapis\.com|api\.line\.me|openai\.com|generativelanguage\.googleapis\.com/i.test(url));
  assert.deepEqual(forbidden, [], `Forbidden network requests: ${forbidden.join(', ')}`);
  assert(requests.some((url) => url.startsWith(origin)), 'Static page was not loaded from the demo origin');
  console.log(JSON.stringify({ok: true, acceptance: 'static demo', requestCount: requests.length, forbiddenRequests: forbidden, runId: randomUUID()}, null, 2));
}

try {
  await main();
} finally {
  await browser?.close();
  if (server?.pid) {
    try { process.kill(-server.pid, 'SIGTERM'); } catch { server.kill(); }
  }
}
