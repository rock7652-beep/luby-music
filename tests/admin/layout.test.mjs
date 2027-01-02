// node --test tests/admin/layout.test.mjs：後台各頁字級、字體、溢出與保養時段操作
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { PASSWORD, startServer } from '../expenses/server.mjs';
const { chromium } = createRequire(import.meta.url)('playwright');
let app, browser;
const SHOTS = process.env.SHOTS;
before(async () => { app = await startServer(); browser = await chromium.launch(); });
after(async () => { await browser?.close(); app?.stop(); });
const special = () => { const d = new Date(Date.now() + 3 * 864e5); if (d.getDay() === 6) d.setDate(d.getDate() + 1); return d.toISOString().slice(0, 10); };
const DATES = () => [{ date: special(), slots: ['10:00', '11:00', '14:00'], closedSlots: ['11:00'], active: true }];

async function open(width, login = true) {
  const context = await browser.newContext({ viewport: { width, height: 900 } }), page = await context.newPage(); page.errors = []; page.sent = [];
  page.on('pageerror', e => page.errors.push(String(e))); page.on('dialog', d => d.accept());
  await page.route(/script\.google|jsdelivr|fonts\.g/, route => {
    const q = new URL(route.request().url()).searchParams, action = q.get('action');
    if (action === 'getDates') return route.fulfill({ json: { ok: true, dates: DATES() } });
    if (action === 'getBookings') return route.fulfill({ json: { bookings: [special() + '|14:00'] } });
    if (action === 'setSlotStateV2') { page.sent.push(q.get('state')); return route.fulfill({ json: { ok: true, date: q.get('date'), slot: q.get('slot'), state: q.get('state') } }); }
    return route.abort();
  });
  await page.route('**/api/guitar-dates', route => route.fulfill({ json: { ok: true, dates: DATES() } }));
  await page.route('**/api/articles', route => route.fulfill({ json: { ok: true, articles: [{ id: '1', title: '測試文章', status: 'draft', category: '吉他知識', updated_at: new Date().toISOString(), content_html: '<p>內容</p>' }] } }));
  await page.goto(app.url + '/robots.txt');
  if (login) await page.evaluate(p => fetch('/api/admin-auth', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: p }) }).then(r => r.text()), PASSWORD);
  return page;
}
const audit = page => page.evaluate(() => {
  const bad = [], fonts = new Set(), walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const text = walker.currentNode.textContent.trim(), el = walker.currentNode.parentElement;
    if (!text || el.closest('script,style') || !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
    const s = getComputedStyle(el); fonts.add(s.fontFamily); if (parseFloat(s.fontSize) < 13) bad.push(s.fontSize + ' ' + text);
  }
  return { bad, fonts: [...fonts], overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth, h1: [...document.querySelectorAll('h1')].filter(x => x.checkVisibility()).length };
});
const PAGES = { '/admin/': '#app:not([hidden])', '/admin/registrations/': '.class', '/admin/expenses/': '#app:not([hidden])', '/admin/guitar-care/': '#adminDatesList .slot', '/admin/articles/': '.item[data-id]' };

for (const width of [320, 390, 820, 1440]) test(`每頁字級、字體一致且不溢出：${width}px`, async () => {
  const page = await open(width);
  for (const [url, ready] of Object.entries(PAGES)) {
    await page.goto(app.url + url); await page.waitForSelector(ready);
    const views = url.includes('expenses') ? ['add', 'records', 'reimburse', 'fixed', 'export'] : [''];
    for (const view of views) {
      if (view) await page.locator(`[data-go="${view}"]:visible`).first().click();
      const r = await audit(page);
      assert.deepEqual(r.bad, [], url + view); assert.equal(r.fonts.length, 1, url + view + r.fonts); assert.ok(r.overflow <= 0, url + view); assert.equal(r.h1, 1, url + view);
    }
    if (url !== '/admin/') assert.equal(await page.locator('.bar nav:visible [aria-current]').count(), width >= 1000 ? 1 : 0);
  }
  assert.deepEqual(page.errors, []); await page.context().close();
});

test('保養預約：點一下切換時段、已有預約不可直接關閉、未登入顯示登入框', async () => {
  const page = await open(390); await page.goto(app.url + '/admin/guitar-care/');
  const slot = page.locator('#adminDatesList .slot').nth(1); await slot.waitFor();
  assert.match(await slot.textContent(), /11:00可預約/);
  await slot.click(); await page.locator('#adminDatesList .slot.closed').waitFor(); await page.locator('.admin-toast.success.show').waitFor();
  assert.match(await slot.textContent(), /11:00已關閉$/); assert.equal(await slot.getAttribute('aria-pressed'), 'false');
  await slot.click(); await page.waitForFunction(() => !document.querySelector('#adminDatesList .closed')); assert.deepEqual(page.sent, ['closed', 'open']);
  const list = page.locator('#adminSpecialList'); await list.locator('.booked').waitFor();
  assert.equal(await list.locator('.booked').evaluate(e => e.tagName), 'DIV'); assert.equal(await list.locator('.slot.closed').count(), 1); assert.match(await list.textContent(), /開放中/);
  if (SHOTS) await page.screenshot({ path: SHOTS + '/care.png', fullPage: true });
  const guest = await open(390, false); await guest.goto(app.url + '/admin/guitar-care/'); await guest.locator('#loginOverlay.show .login-card').waitFor();
  await guest.fill('#pwInput', PASSWORD); await guest.click('.login-btn'); await guest.locator('#adminDatesList .slot').first().waitFor(); assert.equal(await guest.isVisible('#loginOverlay'), false);
  assert.deepEqual([...page.errors, ...guest.errors], []); await Promise.all([page.context().close(), guest.context().close()]);
});

test('顧客預約頁不顯示任何後台元件', async () => {
  const page = await open(390, false); await page.goto(app.url + '/guitar-care/'); await page.locator('#bookingForm, form').first().waitFor();
  for (const id of ['#loginOverlay', '#adminPage', '#adminToast']) assert.equal(await page.isVisible(id), false, id);
  assert.equal(await page.locator('link[href*="/assets/admin"]').count(), 0); await page.context().close();
});
