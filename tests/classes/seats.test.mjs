import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { startServer, PASSWORD } from '../expenses/server.mjs';
import { reserveSeat } from '../../api/_lib/class-seats.js';
import { createRegisterHandler } from '../../api/register.js';

const { chromium } = createRequire(import.meta.url)('playwright');
const SHOTS = process.env.SHOTS;
const KEY = '1/5|週二|21:00|曾筠藩', OTHER = '1/7|週四|19:00|張鈺君';
const ROW = key => `.row[data-i="${globalThis.LUBY_CLASSES.findIndex(c => globalThis.LUBY_CLASS_KEY(c) === key)}"]`;
let app, browser;
before(async () => { process.env.APPS_SCRIPT_URL = 'https://script.invalid/x'; app = await startServer(); browser = await chromium.launch(); });
after(async () => { await browser?.close(); app?.stop(); });

async function open(path, viewport = { width: 390, height: 844 }, login = true) {
  const context = await browser.newContext({ viewport }); const page = await context.newPage();
  page.errors = []; page.on('pageerror', e => page.errors.push(e.message));
page.setDefaultTimeout(8000);
  if (login) {
    await page.goto(app.url + '/robots.txt');
    await page.evaluate(p => fetch('/api/admin-auth', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: p }) }), PASSWORD);
  }
  const loaded = page.waitForResponse(r => r.url().endsWith('/api/class-seats')).then(r => r.finished());
  await page.goto(app.url + path); await loaded; await page.evaluate(() => new Promise(r => setTimeout(r, 50)));
  return page;
}
const post = (page, body) => page.evaluate(async b => { const r = await fetch('/api/class-seats', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); return r.status; }, body);

test('班表：37 班、識別不重複，只有週二 21:00 入門班預設額滿', () => {
  assert.equal(globalThis.LUBY_CLASSES.length, 37);
  assert.equal(new Set(globalThis.LUBY_CLASSES.map(globalThis.LUBY_CLASS_KEY)).size, 37);
  assert.deepEqual(globalThis.LUBY_CLASSES.filter(c => c.seats === 0).map(globalThis.LUBY_CLASS_KEY), [KEY]);
});

test('三個報名頁：額滿班不可選，其他班可選，測驗不推薦額滿班', async () => {
  await Promise.all(['/course/', '/register.html', '/register-v4.html'].map(async path => {
    const page = await open(path, undefined, false);
    await page.locator('.cd-trigger:visible').click();
    const full = page.locator('.cd-opt.full:visible'); assert.equal(await full.count(), 1); assert.match(await full.textContent(), /21:00.*吉他入門.*已額滿/);
    if (SHOTS && path === '/course/') { await full.scrollIntoViewIfNeeded(); await page.screenshot({ path: SHOTS + '/course-full.png' }); }
    await full.click(); assert.equal(await page.locator('.class-card').count(), 0);
    await page.locator('.cd-opt:not(.full):visible').first().click(); assert.equal(await page.locator('.class-card').count(), 1);
    await page.locator('.tab[data-mode=new]').click();
    for (let i = 0; i < 3; i += 1) await page.locator('.quiz-opt').first().click();
    assert.match(await page.textContent('#quizArea'), /吉他入門[\s\S]*週四 19:00/);
    assert.deepEqual(page.errors, []); await page.context().close();
  }));
});

test('後台：增額、減額、輸入、額滿、重新開放；報名頁同步', async () => {
  const page = await open('/admin/classes/'), row = page.locator(ROW(KEY)), other = page.locator(ROW(OTHER));
  const state = (target, text) => target.locator('.state', { hasText: text }).waitFor({ timeout: 5000 });
  await state(row, '已額滿'); await state(other, '開放・不限');
  await row.getByLabel('加一個名額').click(); await state(row, '剩 1 名');
  await row.getByLabel('加一個名額').click(); await state(row, '剩 2 名');
  await row.getByLabel('減一個名額').click(); await state(row, '剩 1 名');
  await other.locator('input').fill('5'); await other.locator('input').press('Enter'); await state(other, '剩 5 名');
  if (SHOTS) await page.screenshot({ path: SHOTS + '/seats-phone.png' });
  const course = await open('/course/', undefined, false);
  assert.equal(await course.locator('.cd-opt.full').count(), 0);
  await course.locator('.cd-trigger:visible').click();
  await course.locator(`.cd-opt[data-value="9"]:visible`).click(); assert.match(await course.textContent('.class-card'), /剩餘 1 名/);
  // 顧客填表途中店長設為額滿：送出被擋下且不轉送
  await row.locator('.toggle').click(); await state(row, '已額滿');
  await course.fill('#fName', '測試'); await course.fill('#fPhone', '0912345678'); await course.fill('#fLast4', '1234');
  await course.locator('#cgHasGuitarG .chip').first().click(); await course.click('#submitBtn');
  await course.locator('.cd-opt.full').first().waitFor({ state: 'attached' });
  assert.equal(await course.locator('.class-card').count(), 0);
  assert.equal(await course.inputValue('#fName'), '測試');
  await row.locator('.toggle').click(); await state(row, '開放・不限');
  assert.equal(app.db.sql("select count(*) from class_seat_changes where scope='preview'"), '6');
  assert.equal(app.db.sql("select count(*) from class_seats where scope='production'"), '0');
  assert.deepEqual([...page.errors, ...course.errors], []);
  await Promise.all([page.context().close(), course.context().close()]);
});

test('兩台裝置同時調整：不覆蓋並載入最新名額', async () => {
  const a = await open('/admin/classes/'), b = await open('/admin/classes/', { width: 1440, height: 900 });
  const messages = []; b.on('dialog', d => { messages.push(d.message()); d.accept(); });
  await a.locator(ROW(OTHER)).locator('input').fill('3'); await a.locator(ROW(OTHER)).locator('input').press('Enter');
  await a.locator(ROW(OTHER)).locator('.state', { hasText: '剩 3 名' }).waitFor();
  await b.locator(ROW(OTHER)).getByLabel('減一個名額').click();
  await b.locator(ROW(OTHER)).locator('.state', { hasText: '剩 3 名' }).waitFor();
  await b.waitForFunction(() => !document.querySelector('.toggle').disabled);
  assert.match(messages[0], /另一台裝置/);
  for (const [name, width] of [['mac', 1440], ['pad', 820], ['small', 320]]) {
    await b.setViewportSize({ width, height: 900 });
    assert.ok(await b.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), name);
    if (SHOTS) await b.screenshot({ path: `${SHOTS}/seats-${name}.png` });
  }
  await Promise.all([a.context().close(), b.context().close()]);
});

test('權限與輸入：未登入不可改、格式錯誤拒絕、資料表不可直接讀取', async () => {
  const guest = await open('/course/', undefined, false), admin = await open('/admin/classes/');
  assert.equal(await post(guest, { key: KEY, seats: 9, version: 0 }), 401);
  for (const bad of [{ seats: -1 }, { seats: 1.5 }, { seats: 100 }, { seats: '3' }, { key: 'x' }, { version: null }]) assert.equal(await post(admin, { key: KEY, seats: 1, version: 0, ...bad }), 400);
  for (const role of ['anon', 'authenticated', 'service_role']) assert.throws(() => app.db.sql('select * from class_seats', role), /permission denied/);
  for (const role of ['anon', 'authenticated']) assert.throws(() => app.db.sql("select class_seats_list('preview')", role), /permission denied/);
  await Promise.all([guest.context().close(), admin.context().close()]);
});

test('名額服務中斷：沿用班表預設值，額滿班仍擋下、其他班可報名', async () => {
  const body = key => { const [classStartDate, classDay, classTime, classTeacher] = key.split('|'); return { classStartDate, classDay, classTime, classTeacher }; };
  const down = () => Promise.reject(new Error('down')), hang = () => new Promise(() => {});
  assert.equal((await reserveSeat(down, body(KEY))).full, true); assert.equal((await reserveSeat(down, body(OTHER))).full, false);
  assert.equal((await reserveSeat(hang, body(OTHER), 20)).full, false);
  app.control.seatsDown = true;
  const page = await open('/course/', undefined, false); assert.equal(await page.locator('#fNextClass option:disabled').count(), 1);
  const admin = await open('/admin/classes/'); assert.match(await admin.textContent('#status'), /系統發生錯誤/); assert.equal(await admin.locator('.toggle:enabled').count(), 0);
  app.control.seatsDown = false; await Promise.all([page.context().close(), admin.context().close()]);
});

// 正式環境的 register：真正的資料庫＋模擬 Apps Script
async function production(reply, run) {
  const original = globalThis.fetch, sent = []; process.env.VERCEL_ENV = 'production';
  globalThis.fetch = async (url, o) => { const body = JSON.parse(o.body); sent.push(body); return reply(body); };
  const handler = createRegisterHandler(app.db.rpc);
  const call = body => new Promise(resolve => { const res = { setHeader() {}, status(s) { this.code = s; return this; }, json(b) { resolve({ ...b, code: this.code, reason: b.code }); } }; handler({ method: 'POST', headers: {}, body }, res); });
  app.db.sql('truncate class_seats, class_seat_changes, class_seat_holds');
  try { await run(call, sent); } finally { globalThis.fetch = original; process.env.VERCEL_ENV = 'preview'; }
}
const ok = () => new Response('{"ok":true}');
const person = (key, phone, name = 'A', extra = {}) => { const [classStartDate, classDay, classTime, classTeacher] = key.split('|'); return { courseType: 'group', name, phone, finalPrice: 1, transferLast4: '1234', className: '吉他入門', classId: 1, classStartDate, classDay, classTime, classTeacher, ...extra }; };
const setSeats = n => app.db.sql(`insert into class_seats(scope,class_key,label,seats) values ('production','${OTHER}','x',${n}) on conflict (scope,class_key) do update set seats=excluded.seats`);
const seats = () => app.db.sql(`select coalesce(seats::text,'null') from class_seats where scope='production' and class_key='${OTHER}'`);

test('自動扣名額：剩 1 與額滿隨信提醒，額滿後擋下且不轉送', () => production(ok, async (call, sent) => {
  setSeats(3);
  for (const phone of ['0911111111', '0922222222', '0933333333']) assert.equal((await call(person(OTHER, phone, 'A', { note: '原備註' }))).code, 200);
  assert.deepEqual(sent.map(b => b.note), ['原備註', '原備註　【名額提醒】此班剩 1 名', '原備註　【名額提醒】此班已額滿，已自動停止報名']);
  const full = await call(person(OTHER, '0944444444')); assert.equal(full.code, 409); assert.equal(full.reason, 'class_full'); assert.match(full.error, /已額滿/);
  assert.equal(sent.length, 3); assert.equal(seats(), '0');
  assert.equal((await call(person(KEY, '0911111111'))).code, 409); assert.equal(sent.length, 3);
}));

test('同時搶最後一名只有一人成功；同一人重送不重複扣；同電話不同姓名分別計算', () => production(ok, async (call, sent) => {
  setSeats(1);
  const codes = (await Promise.all(Array.from({ length: 8 }, (_, i) => call(person(OTHER, '091000000' + i))))).map(r => r.code).sort();
  assert.deepEqual(codes, [200, 409, 409, 409, 409, 409, 409, 409]); assert.equal(sent.length, 1);
  setSeats(5);
  await call(person(OTHER, '0955555555', '王 小明')); await call(person(OTHER, '0955555555', '王小明')); assert.equal(seats(), '4');
  await call(person(OTHER, '0955555555', '王小美')); assert.equal(seats(), '3');
}));

test('明確失敗還回名額；結果不明保留；重送失敗不多還', async () => {
  let mode = 'reject';
  await production(() => { if (mode === 'reject') return new Response('{"ok":false,"error":"x"}'); if (mode === 'down') throw new Error('net'); return ok(); }, async call => {
    setSeats(2); const a = person(OTHER, '0966666666');
    assert.equal((await call(a)).code, 400); assert.equal(seats(), '2');
    mode = 'down'; assert.equal((await call(a)).code, 500); assert.equal(seats(), '1');
    mode = 'reject'; assert.equal((await call(a)).code, 400); assert.equal(seats(), '1');
    mode = 'ok'; assert.equal((await call(a)).code, 200); assert.equal(seats(), '1');
  });
});

test('不限名額的班、個人班與自組班：照常轉送、不建立名額資料', () => production(ok, async (call, sent) => {
  assert.equal((await call(person(OTHER, '0977777777'))).code, 200);
  assert.equal((await call({ courseType: 'private', name: 'A', phone: '0912345678', timeSlots: ['x'], level: 'x', hasGuitar: 'no' })).code, 200);
  assert.equal(sent.length, 2); assert.equal(sent[0].note, undefined);
  assert.equal(app.db.sql('select count(*) from class_seats'), '0'); assert.equal(app.db.sql('select count(*) from class_seat_holds'), '0');
}));

test('Preview 整套流程：報名成功自動減 1、後台看得到，且不轉送真正名單', async () => {
  app.db.sql('truncate class_seats, class_seat_changes, class_seat_holds');
  const admin = await open('/admin/classes/'), row = admin.locator(ROW(KEY));
  await row.getByLabel('加一個名額').click(); await row.locator('.state', { hasText: '剩 1 名' }).waitFor();
  const course = await open('/course/', undefined, false);
  await course.locator('.cd-trigger:visible').click(); await course.locator('.cd-opt[data-value="9"]:visible').click();
  await course.fill('#fName', '測試'); await course.fill('#fPhone', '0912345678'); await course.fill('#fLast4', '1234');
  await course.locator('#cgHasGuitarG .chip').first().click(); await course.click('#submitBtn');
  await course.locator('#page-success.active').waitFor();
  const old = admin.waitForEvent('dialog').then(async d => { const text = d.message(); await d.accept(); return text; });
  row.getByLabel('加一個名額').click(); assert.match(await old, /新報名/); await row.locator('.state', { hasText: '已額滿' }).waitFor();
  assert.equal(app.db.sql("select string_agg(source, ',' order by id) from class_seat_changes"), 'admin,registration');
  await Promise.all([admin.context().close(), course.context().close()]);
});
