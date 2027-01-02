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
  const context = await browser.newContext({ viewport: { width, height: 900 } }), page = await context.newPage(); page.errors = []; page.sent = []; page.booked = [special() + '|14:00'];
  page.on('pageerror', e => page.errors.push(String(e))); page.on('dialog', d => d.accept());
  await page.route(/script\.google|jsdelivr|fonts\.g/, async route => {
    const q = new URL(route.request().url()).searchParams, action = q.get('action');
    if (action === 'getDates') return route.fulfill({ json: { ok: true, dates: DATES() } });
    if (action === 'getBookings') { page.reads = (page.reads || 0) + 1; await page.hold; if (page.down) return route.abort(); return route.fulfill({ json: { bookings: page.booked } }); }
    if (action === 'cancelBooking') { if (!page.stuck) page.booked = page.booked.filter(k => k !== q.get('key')); return route.fulfill({ json: { ok: true } }); }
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
  assert.equal(await page.locator('link[href*="/assets/admin"]').count(), 0);
await page.locator('.date-tab', { hasText: '可選' }).first().waitFor(); assert.equal(page.reads, 1); assert.deepEqual(page.errors, []); await page.context().close();
});

test('保養預約：未確認前不顯示可預約、自動更新、失敗可重讀、取消以實際結果為準', async () => {
  const page = await open(390); await page.clock.install(); let release; page.hold = new Promise(r => { release = r; });
  const sat = page.locator('#adminDatesList .slot'), list = page.locator('#adminSpecialList');
  await page.goto(app.url + '/admin/guitar-care/'); await sat.first().waitFor();
  assert.match(await sat.first().textContent(), /確認中/); assert.equal(await page.locator('.slot', { hasText: '可預約' }).count(), 0);
  release(); await list.locator('.booked').waitFor(); assert.match(await sat.first().textContent(), /可預約/); assert.equal(page.reads, 1);
  // 開關其他時段時，已預約的格子不可閃回可預約
  await sat.nth(1).click(); assert.equal(await list.locator('.booked').count(), 1);
  // 別人新預約：20 秒內自動出現；取消的也會消失
  page.booked = [special() + '|10:00']; await page.clock.runFor(20500); await list.locator('.booked', { hasText: '10:00' }).waitFor(); assert.equal(await list.locator('.booked').count(), 1);
  // 再次開啟：已知預約立即顯示
  page.hold = new Promise(r => { release = r; }); await page.reload(); await list.locator('.booked', { hasText: '10:00' }).waitFor(); assert.match(await sat.first().textContent(), /確認中/); release(); await sat.first().filter({ hasText: '可預約' }).waitFor();
  // 後端沒真的取消時，不可顯示成功
  page.stuck = true; await list.locator('.booked button').click(); await page.locator('.admin-toast.error.show').waitFor(); assert.equal(await list.locator('.booked').count(), 1);
  page.stuck = false; await list.locator('.booked button').click(); await page.locator('.admin-toast.success.show', { hasText: '已釋放' }).waitFor(); assert.equal(await list.locator('.booked').count(), 0);
  // 讀取失敗要說明並可重讀
  page.down = true; await page.clock.runFor(20500); await page.locator('#bookingState.failed').waitFor();
  page.down = false; await page.click('#bookingState button'); await page.locator('#bookingState:not(.failed)', { hasText: '更新於' }).waitFor();
  assert.deepEqual(page.errors, []); await page.context().close();
});

test('顧客預約表單：字級、先選日期再選時段、約滿不可選、保留已選、送出內容不變', async () => {
  for (const width of [320, 390, 820, 1440]) {
    const page = await open(width, false); await page.goto(app.url + '/guitar-care/'); await page.locator('.date-tab', { hasText: '可選' }).first().waitFor();
    const small = await audit(page); assert.deepEqual(small.bad.filter(x => parseFloat(x) < 14), []); assert.ok(small.overflow <= 0, String(width)); assert.equal(small.h1, 1);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/form-${width}.png`, fullPage: true }); assert.deepEqual(page.errors, []); await page.context().close();
  }
  const page = await open(390, false); await page.clock.install({ time: new Date('2027-01-09T03:30:00Z') }); // 台灣週六 11:30
  let release; page.hold = new Promise(r => { release = r; }); page.booked = ['2027-01-09|14:00', '2027-01-16|10:00'];
  const posts = []; await page.route(/script\.google/, async route => { if (route.request().method() !== 'POST') return route.fallback(); posts.push(JSON.parse(route.request().postData())); return route.fulfill({ body: 'ok' }); });
  await page.goto(app.url + '/guitar-care/'); await page.locator('.date-tab').first().waitFor();
  const slot = (d, t) => page.locator(`input[data-date="${d}"][data-time="${t}"]`), tap = (d, t) => page.locator(`.tsi:has(input[data-date="${d}"][data-time="${t}"]) label`).click();
  assert.equal(await page.locator('#dateSlotsContainer input:enabled').count(), 0); assert.match(await page.textContent('.date-tab'), /確認中/); release();
  await page.locator('.date-tab', { hasText: '可選 5 個' }).first().waitFor(); // 10、11 點已過，14:00 約滿
  assert.equal(await slot('2027-01-09', '11:00').isDisabled(), true); assert.equal(await slot('2027-01-09', '14:00').isDisabled(), true); assert.equal(await page.locator('.date-block:visible').count(), 1);
  // 未填就送出：不可寫入
  await page.click('#submitBtn'); assert.equal(await page.isVisible('#slotErr'), true); assert.equal(posts.length, 0);
  await page.fill('#fname', '測試'); await page.fill('#fphone', '0912-345-678'); await page.fill('#femail', 'a@example.com'); await page.selectOption('#fqty', '2'); await page.check('#fconsent');
  await tap('2027-01-09', '15:00'); await page.locator('.date-tab').nth(1).click(); await tap('2027-01-16', '11:00'); assert.match(await page.textContent('.picked'), /1月9日（六） 15:00、1月16日（六） 11:00/);
  // 其中一個剛被別人約走：說明並保留另一個
  page.booked.push('2027-01-16|11:00'); await page.clock.runFor(60500); await page.locator('.warn', { hasText: '1月16日（六） 11:00 剛被預約' }).waitFor();
  assert.equal(await slot('2027-01-09', '15:00').isChecked(), true); assert.equal(await slot('2027-01-16', '11:00').isDisabled(), true); assert.equal(await page.inputValue('#fname'), '測試');
  await page.click('#submitBtn'); assert.match(await page.textContent('#slotErr'), /請選 2 個時段（已選 1 個）/); assert.equal(posts.length, 0);
  await tap('2027-01-16', '12:00'); await page.click('#submitBtn'); await page.locator('#successScreen').waitFor({ state: 'visible' });
  assert.deepEqual(posts, [['1月9日（六） 15:00', '2027-01-09|15:00'], ['1月16日（六） 12:00', '2027-01-16|12:00']].map(([booking_date, booking_date_key]) => ({ action: 'addBooking', name: '測試', phone: '0912-345-678', email: 'a@example.com', booking_date, booking_date_key, guitar_qty: '2 把', notes: '無' })));
  // 讀不到預約：不可選，提供重讀
  const down = await open(390, false); down.down = true; await down.goto(app.url + '/guitar-care/'); await down.locator('.slots-note.warn button').waitFor(); assert.equal(await down.locator('#dateSlotsContainer input').count(), 0);
  down.down = false; await down.click('.slots-note.warn button'); await down.locator('.date-tab', { hasText: '可選' }).first().waitFor();
  assert.deepEqual([...page.errors, ...down.errors], []); await Promise.all([page.context().close(), down.context().close()]);
});
