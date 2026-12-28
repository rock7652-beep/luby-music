// node --test tests/expenses/ui.test.mjs（需要全域 Playwright 與 Chromium）
import test, { after, before, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { PASSWORD, startServer } from './server.mjs';
import { ExpenseError, signature } from '../../api/_lib/expense-core.js';

const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');
const SHOTS = process.env.SHOTS;
let app, browser, contexts = [], errors = [];
const KEY = 'luby-expense-preview-v1', LEDGER = 'luby-expense-reimbursements-v1';
const DEVICES = { iPhone: { ...devices['iPhone 14'], defaultBrowserType: undefined }, iPad: { ...devices['iPad Pro 11'], defaultBrowserType: undefined }, Mac: { viewport: { width: 1440, height: 900 } } };

before(async () => { app = await startServer(); browser = await chromium.launch(); });
after(async () => { await browser?.close(); app?.stop(); });
beforeEach(() => { app.control.fail = null; app.control.privateData = null; errors = []; app.db.sql('truncate expense_ledgers, expense_entries, expense_reviews, expense_batches, expense_batch_items, expense_imports, expense_operations'); });
afterEach(async () => { for (const c of contexts) await c.close(); contexts = []; assert.deepEqual(errors, []); });

async function open(device, { storage } = {}) {
  const context = await browser.newContext({ ...DEVICES[device], acceptDownloads: true }); contexts.push(context);
  const page = await context.newPage(); page.dialogs = [];
  page.on('pageerror', e => errors.push(String(e)));
  page.on('dialog', d => { page.dialogs.push(d.message()); d.accept(); });
  await page.goto(app.url + '/robots.txt');
  if (storage) await page.evaluate(s => { for (const [k, v] of Object.entries(s)) localStorage.setItem(k, v); }, storage);
  await page.evaluate(p => fetch('/api/admin-auth', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: p }) }), PASSWORD);
  await page.goto(app.url + '/admin/expenses/'); await page.waitForSelector('#app:not([hidden])');
  return page;
}
const go = (page, name) => page.locator(`[data-go="${name}"]:visible`).first().click();
const toastSays = (page, t) => page.waitForFunction(x => document.getElementById('saved').textContent.includes(x), t);
async function fill(page, { item, amount, personal, note }) {
  await page.fill('#item', item); await page.fill('#amount', String(amount));
  if (personal) await page.locator('label.choice', { hasText: '個人代墊' }).click();
  if (note) { await page.locator('#expenseNoteDetails summary').click(); await page.fill('#note', note); }
}
const syncNow = page => page.evaluate(() => window.dispatchEvent(new Event('online')));
const record = (page, name) => page.locator('.record-row', { hasText: name });

test('iPhone 記帳 → Mac 同步報銷 → iPad 看到並撤銷；三台一致', async () => {
  const phone = await open('iPhone'), mac = await open('Mac'), pad = await open('iPad');
  await fill(phone, { item: '琴弦', amount: 1200, personal: true, note: '供應商甲' });
  await phone.click('#saveExpense'); await toastSays(phone, '已儲存');
  await syncNow(mac); await record(mac, '琴弦').waitFor();
  await go(mac, 'reimburse'); await mac.locator('[data-payee-all]').check(); await mac.click('#openBatch');
  await mac.check('#confirmTransfer'); await mac.locator('#batchForm button[type=submit]').click(); await toastSays(mac, '已登記報銷');
  await syncNow(pad); await go(pad, 'reimburse'); await pad.locator('[data-reim=history]').click();
  await pad.locator('.history-summary').click(); await pad.locator('[data-undo]').click();
  await pad.fill('#undoReason', '誤標'); await pad.locator('#undoForm button[type=submit]').click(); await toastSays(pad, '已撤銷');
  await syncNow(phone); await go(phone, 'reimburse');
  await phone.waitForFunction(() => document.getElementById('pendingAmount').textContent === 'NT$1,200');
  assert.equal(await phone.evaluate(() => Object.keys(localStorage).length), 0, '不得再把帳務寫入瀏覽器');
});

test('兩台同時編輯：後者被擋下，輸入內容仍在畫面', async () => {
  const phone = await open('iPhone'), mac = await open('Mac');
  await fill(phone, { item: '運費', amount: 100 }); await phone.click('#saveExpense'); await toastSays(phone, '已儲存'); await syncNow(mac);
  for (const p of [phone, mac]) { await go(p, 'records'); await record(p, '運費').locator('summary').click(); await p.locator('[data-edit]').click(); }
  await phone.fill('#amount', '111'); await phone.click('#saveExpense'); await toastSays(phone, '已更新');
  await mac.fill('#amount', '222'); await syncNow(mac);
  await mac.waitForFunction(() => document.getElementById('recordCount').textContent.includes('NT$111') && document.getElementById('monthTotal').textContent === 'NT$111');
  await Promise.all([mac.waitForEvent('dialog'), mac.click('#saveExpense')]);
  await mac.waitForFunction(() => !document.getElementById('app').hasAttribute('aria-busy'));
  assert.match(mac.dialogs.at(-1), /另一台裝置修改/); assert.equal(await mac.inputValue('#amount'), '222');
  assert.equal(app.db.sql('select amount from expense_entries'), '111');
  await mac.click('#cancelEdit'); assert.match(await record(mac, '運費').textContent(), /NT\$111/);
});

test('回應遺失後重按儲存不會重複記帳', async () => {
  const page = await open('iPhone');
  await fill(page, { item: '電費', amount: 900 });
  let dropped = false;
  await page.route('**/api/expenses', async route => { if (route.request().method() === 'POST' && !dropped) { dropped = true; await route.fetch(); return route.abort(); } return route.continue(); });
  await page.click('#saveExpense'); await page.waitForFunction(() => !document.getElementById('app').hasAttribute('aria-busy'));
  assert.match(page.dialogs.at(-1), /連線中斷/); assert.equal(await page.inputValue('#item'), '電費');
  await page.click('#saveExpense'); await toastSays(page, '已儲存');
  assert.equal(app.db.sql('select count(*) from expense_entries'), '1');
});

test('登入逾時：不跳頁、不清除輸入', async () => {
  const page = await open('Mac'); await go(page, 'add'); await fill(page, { item: '保留我', amount: 5 });
  await page.context().clearCookies(); await page.click('#saveExpense');
  await page.waitForFunction(() => !document.getElementById('app').hasAttribute('aria-busy'));
  assert.match(page.dialogs.at(-1), /登入已逾時/); assert.equal(await page.inputValue('#item'), '保留我');
});

test('舊 iPhone 資料：備份、核對、匯入、不更動原資料、不可重複', async () => {
  const a = { id: 1787400000001, createdAt: 1787400000001, date: '2026-09-01', item: '琴弦<b>', amount: 1200, payment: '個人代墊', note: '備註甲' };
  const b = { id: 1787400000002, createdAt: 1787400000002, date: '2026-10-02', item: '廣告', amount: 3000, payment: '公司轉帳', note: '' };
  const ledger = { reviews: {}, batches: [{ id: 'b1', payee: '甲', date: '2026-09-09', reference: '', createdAt: '2026-09-09T00:00:00.000Z', total: 1200, revokedAt: '2026-09-10T00:00:00.000Z', undoReason: '誤標', items: [{ ref: 'custom:' + a.id, date: a.date, item: a.item, amount: 1200, payment: a.payment, signature: signature(a) }] }] };
  const storage = { [KEY]: JSON.stringify([a, b]), [LEDGER]: JSON.stringify(ledger) };
  app.control.privateData = { baseMonthTotals: { 1: 500 }, augustBase: [], fixed: [['店租', 30000, '每月']] };
  const page = await open('iPhone', { storage });
  assert.match(await page.textContent('#legacyBannerText'), /2 筆/);
  if (SHOTS) await page.screenshot({ path: SHOTS + '/iphone-add-banner.png' });
  await page.click('#legacyBannerGo');
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#legacyImport')]);
  assert.deepEqual(JSON.parse(await readFile(await download.path(), 'utf8')).localStorage, storage);
  await page.waitForSelector('#importDialog[open]'); assert.match(await page.textContent('#importReport'), /2 筆 · NT\$4,200/);
  if (SHOTS) await page.screenshot({ path: SHOTS + '/iphone-import.png' });
  assert.equal(app.db.sql('select count(*) from expense_entries'), '0');
  await page.check('#importConfirm'); await page.click('#importSubmit'); await page.locator('#importReport', { hasText: '核對一致' }).waitFor();
  await page.click('#importCancel'); assert.equal(await page.isHidden('#legacyBanner'), true);
  assert.deepEqual(await page.evaluate(() => ({ ...localStorage })), storage, '原資料必須逐字不變');
  await page.click('#legacyImport'); await page.locator('#importReport', { hasText: '不需再匯入' }).waitFor(); await page.click('#importCancel');
  assert.equal(app.db.sql('select count(*) from expense_entries'), '2');
  const mac = await open('Mac'); await mac.selectOption('#monthFilter', 'all');
  assert.equal(await mac.locator('.record-row').count(), 2); assert.equal(await mac.locator('#expenseList b').count(), 0);
  await go(mac, 'fixed'); assert.match(await mac.textContent('#fixedList'), /店租/);
  const [backup] = await (async () => { await go(mac, 'export'); return Promise.all([mac.waitForEvent('download'), mac.click('#exportBackup')]); })();
  const saved = JSON.parse(await readFile(await backup.path(), 'utf8'));
  assert.equal(saved.custom.length, 2); assert.equal(saved.ledger.batches[0].undoReason, '誤標');
});

test('雲端未就緒：不顯示 0 元假象，仍可備份舊資料', async () => {
  app.control.fail = { error: new ExpenseError(503, 'not_ready', '雲端支出資料表尚未建立。') };
  const page = await open('iPhone', { storage: { [KEY]: '[{"broken"' } });
  assert.match(await page.textContent('#storageNotice'), /尚未建立/);
  assert.equal(await page.isVisible('.bottom-nav'), false); assert.equal(await page.isVisible('#exportBackup'), false);
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#legacyBackup')]);
  assert.equal(JSON.parse(await readFile(await download.path(), 'utf8')).localStorage[KEY], '[{"broken"');
  if (SHOTS) await page.screenshot({ path: SHOTS + '/iphone-not-ready.png' });
});

test('Preview 工具與五頁 RWD：無水平溢出', async () => {
  for (const device of Object.keys(DEVICES)) {
    app.db.sql('select expense_reset_preview()');
    const page = await open(device);
    await go(page, 'export'); await page.click('#loadDemo'); await toastSays(page, '已載入');
    for (const name of ['add', 'records', 'reimburse', 'fixed', 'export']) {
      await go(page, name); await page.waitForSelector(`[data-panel="${name}"].active`);
      const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok(over <= 0, device + ' ' + name + ' 溢出 ' + over);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/${device}-${name}.png` });
    }
    await page.setInputFiles('#csvFile', { name: 'a.csv', mimeType: 'text/csv', buffer: Buffer.from('\ufeff"日期","項目","金額","付款方式","備註"\n"2026-09-01","郵資","28","公司轉帳","a,b"') });
    await page.waitForSelector('#importDialog[open]'); await page.check('#importConfirm'); await page.click('#importSubmit'); await page.locator('#importReport', { hasText: '核對一致' }).waitFor(); await page.click('#importCancel');
    await page.click('#resetPreview'); await toastSays(page, '已清空');
    assert.equal(app.db.sql('select count(*) from expense_entries'), '0');
    await page.context().close(); contexts.pop();
  }
});

test('待核對：單行高密度、勾選後核對、全部核對完自動隱藏', async () => {
  for (const device of Object.keys(DEVICES)) {
    app.db.sql('select expense_reset_preview()');
    const page = await open(device);
    const custom = Array.from({ length: 32 }, (_, i) => ({ id: 1787400000100 + i, createdAt: 1, date: '2026-11-' + String(i % 28 + 1).padStart(2, '0'), item: i % 9 ? '蝦皮廣告' : '115下半年記帳費較長的項目名稱', amount: 1000 + i, payment: '個人代墊', note: i === 3 ? '備註內容' : '' }));
    await page.evaluate(source => fetch('/api/expenses', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'import', requestId: crypto.randomUUID(), source }) }), { kind: 'device', custom });
    await syncNow(page); await go(page, 'reimburse');
    await page.locator('[data-reim=review]').click(); await page.waitForSelector('[data-review-pick]');
    assert.equal(await page.locator('#reviewList button').count(), 0);
    const height = (await page.locator('#reviewList .reim-pick').nth(1).boundingBox()).height;
    assert.ok(height <= 46, device + ' 列高 ' + height);
    await page.locator('[data-review-pick]').first().check();
    assert.match(await page.textContent('#reviewSelectedCount'), /1 筆/);
    const bar = await page.locator('#reviewBatch').boundingBox(), nav = await page.locator('.bottom-nav').boundingBox();
    assert.ok(bar.y + bar.height <= (device === 'iPhone' ? nav.y : page.viewportSize().height), device + ' 操作列須在可視範圍');
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/${device}-review.png` });
    await page.click('#reviewBatch'); await page.locator('#reviewForm button[type=submit]').click(); await toastSays(page, '已確認為待報銷');
    assert.equal(await page.textContent('#reviewCount'), '31');
    await page.check('#reviewSelectAll'); await page.click('#reviewBatch');
    await page.selectOption('#reviewDecision', 'paid'); await page.fill('#reviewPaidDate', '2026-12-01');
    await page.locator('#reviewForm button[type=submit]').click(); await toastSays(page, '已補登歷史匯款');
    assert.equal(await page.isVisible('[data-reim=review]'), false); assert.equal(await page.isVisible('#pendingPanel'), true);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/${device}-reviewed.png` });
    await go(page, 'records'); assert.equal(await page.isVisible('#reviewShortcut'), false);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth));
    await page.context().close(); contexts.pop();
  }
});

test('送出後立即顯示處理中，完成或失敗都還原按鈕', async () => {
  app.db.sql('select expense_reset_preview()');
  const page = await open('Mac');
  let release, fail = false;
  await page.route('**/api/expenses', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    await new Promise(resolve => { release = resolve; });
    return fail ? route.abort() : route.continue();
  });
  const label = await page.textContent('#saveExpense');
  const fill = async () => { await page.fill('[name=item]', '測試處理中'); await page.fill('[name=amount]', '10'); };
  await go(page, 'add'); await fill(); await page.click('#saveExpense');
  assert.equal(await page.textContent('#saveExpense'), '處理中…');
  while (!release) await page.waitForTimeout(10);
  release(); release = null; await toastSays(page, '已儲存');
  assert.equal(await page.textContent('#saveExpense'), label);
  fail = true; await fill();
  const alert = page.waitForEvent('dialog'); await page.click('#saveExpense');
  while (!release) await page.waitForTimeout(10);
  release(); const box = await alert; await box.accept().catch(() => {});
  await page.waitForFunction(text => document.querySelector('#saveExpense').textContent === text, label);
  assert.equal(await page.inputValue('[name=item]'), '測試處理中');
});
