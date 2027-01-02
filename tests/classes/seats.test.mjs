import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { startServer, PASSWORD } from '../expenses/server.mjs';
import { reserveSeat } from '../../api/_lib/class-seats.js';
import { createRegisterHandler } from '../../api/register.js';

const { chromium } = createRequire(import.meta.url)('playwright');
const SHOTS = process.env.SHOTS;
const KEY = '1/5|週二|21:00|曾筠藩', OTHER = '1/7|週四|19:00|張鈺君';
const ROW = key => `.class[data-i="${globalThis.LUBY_CLASSES.findIndex(c => globalThis.LUBY_CLASS_KEY(c) === key)}"]`;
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
const post = (page, body) => page.evaluate(async b => { const r = await fetch('/api/class-seats', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ items: [b] }) }); return r.status; }, body);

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

const state = async (target, n) => { for (let i = 0; i < 100; i += 1) { if (await target.locator('input').inputValue() === String(n) && await target.locator('input').isEnabled()) return; await new Promise(r => setTimeout(r, 50)); } assert.fail(`名額應為 ${n}，實際 ${await target.locator('input').inputValue()}`); };
test('後台：預設 6 位、增額、減額、輸入、額滿、重新開放；報名頁同步', async () => {
  const page = await open('/admin/registrations/'), row = page.locator(ROW(KEY)), other = page.locator(ROW(OTHER));
  await state(row, 0); await state(other, 6);
  assert.equal(await page.locator('.class input').evaluateAll(list => list.filter(x => x.value === '6').length), 36);
  await row.getByLabel('加一個名額').click(); await state(row, 1);
  await row.getByLabel('加一個名額').click(); await state(row, 2);
  await row.getByLabel('減一個名額').click(); await state(row, 1);
  await other.locator('input').fill('5'); await other.locator('input').press('Enter'); await state(other, 5);
  const course = await open('/course/', undefined, false);
  assert.equal(await course.locator('.cd-opt.full').count(), 0);
  await course.locator('.cd-trigger:visible').click();
  await course.locator(`.cd-opt[data-value="9"]:visible`).click(); assert.match(await course.textContent('.class-card'), /剩餘 1 名/);
  // 顧客填表途中店長設為額滿：送出被擋下且不轉送
  await row.locator('.toggle').click(); await state(row, 0);
  await course.fill('#fName', '測試'); await course.fill('#fPhone', '0912345678'); await course.fill('#fLast4', '1234');
  await course.locator('#cgHasGuitarG .chip').first().click(); await course.click('#submitBtn');
  await course.locator('.cd-opt.full').first().waitFor({ state: 'attached' });
  assert.equal(await course.locator('.class-card').count(), 0);
  assert.equal(await course.inputValue('#fName'), '測試');
  await row.locator('.toggle').click(); await state(row, 6);
  assert.equal(app.db.sql("select count(*) from class_seat_changes where scope='preview'"), '6');
  assert.equal(app.db.sql("select count(*) from class_seats where scope='production'"), '0');
  assert.deepEqual([...page.errors, ...course.errors], []);
  await Promise.all([page.context().close(), course.context().close()]);
});

test('兩台裝置同時調整：不覆蓋並載入最新名額', async () => {
  const a = await open('/admin/registrations/'), b = await open('/admin/registrations/', { width: 1440, height: 900 });
  const messages = []; b.on('dialog', d => { messages.push(d.message()); d.accept(); });
  await a.locator(ROW(OTHER)).locator('input').fill('3'); await a.locator(ROW(OTHER)).locator('input').press('Enter');
  await state(a.locator(ROW(OTHER)), 3);
  await b.locator(ROW(OTHER)).getByLabel('減一個名額').click();
  await state(b.locator(ROW(OTHER)), 3);
  assert.match(messages[0], /另一台裝置/);
  await Promise.all([a.context().close(), b.context().close()]);
});

test('權限與輸入：未登入不可改、格式錯誤拒絕、資料表不可直接讀取', async () => {
  const guest = await open('/course/', undefined, false), admin = await open('/admin/registrations/');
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
  const admin = await open('/admin/registrations/'); assert.match(await admin.textContent('#seatProblem'), /系統發生錯誤/); assert.equal(await admin.locator('.toggle:enabled').count(), 0);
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

test('沒設定過的班預設 6 位、個人班與自組班：照常轉送', () => production(ok, async (call, sent) => {
  assert.equal((await call(person(OTHER, '0977777777'))).code, 200);
  assert.equal((await call({ courseType: 'private', name: 'A', phone: '0912345678', timeSlots: ['x'], level: 'x', hasGuitar: 'no' })).code, 200);
  assert.equal(sent.length, 2); assert.equal(sent[0].note, undefined);
  assert.equal(seats(), '5'); assert.equal(app.db.sql('select count(*) from class_seat_holds'), '1');
}));

test('Preview 整套流程：報名成功自動減 1、後台看得到，且不轉送真正名單', async () => {
  app.db.sql('truncate class_seats, class_seat_changes, class_seat_holds');
  const admin = await open('/admin/registrations/'), row = admin.locator(ROW(KEY));
  await row.getByLabel('加一個名額').click(); await state(row, 1);
  const course = await open('/course/', undefined, false);
  await course.locator('.cd-trigger:visible').click(); await course.locator('.cd-opt[data-value="9"]:visible').click();
  await course.fill('#fName', '測試'); await course.fill('#fPhone', '0912345678'); await course.fill('#fLast4', '1234');
  await course.locator('#cgHasGuitarG .chip').first().click(); await course.click('#submitBtn');
  await course.locator('#page-success.active').waitFor();
  const old = admin.waitForEvent('dialog').then(async d => { const text = d.message(); await d.accept(); return text; });
  row.getByLabel('加一個名額').click(); assert.match(await old, /新報名/); await state(row, 0);
  assert.equal(app.db.sql("select string_agg(source, ',' order by id) from class_seat_changes"), 'admin,registration');
  await Promise.all([admin.context().close(), course.context().close()]);
});

// 名單欄位刻意混用文字與 Google 試算表的日期格式
const LIST = () => {
  const row = (id, name, key, extra = {}) => { const [start, day, time, teacher] = key.split('|'); return { '資料ID': id, '報名日期': new Date(Date.now() - id.length * 36e5).toISOString(), '姓名': name, '電話': '0911000' + String(100 + Number(id.slice(1))), '報名類型': '團體班', '學員類型': '新生', '班級名稱': '吉他入門', '班級程度': '入門', '星期': day, '時間': time, '老師': teacher, '開課日': start, '是否有吉他': '沒有', '應付金額': 3150, '匯款後五碼': '5463', '備註': '', '來源': 'direct', ...extra }; };
  return [
    row('a1', '王小明', OTHER), row('a2', '陳大文', OTHER, { '時間': '1899-12-30T11:00:00.000Z', '開課日': '2027-01-06T16:00:00.000Z', '備註': '想坐前面' }),
    row('a3', '王小明', OTHER, { '電話': 911000101 }), // 同一人重複，試算表把電話存成數字
    row('a4', '測試學員', OTHER), row('a5', '林美麗', '1/4|週一|19:00|張鈺君'), row('a6', '上期學員', '11/2|週一|19:00|張鈺君'),
    row('a7', '對不到', '1/4|週一|19:30|張鈺君'), { '資料ID': 'a8', '報名日期': new Date().toISOString(), '姓名': '<img src=x onerror=alert(1)>', '電話': '0922333444', '報名類型': '個人班', '程度需求': '完全新手', '可上課時段': '平日晚上' },
  ];
};
test('合併頁：名單對應班級、依名單帶入、手動調整過的不再建議', async () => {
  app.db.sql('truncate class_seats, class_seat_changes, class_seat_holds'); app.control.people = LIST();
  const page = await open('/admin/registrations/', { width: 1440, height: 1000 }), a = page.locator(ROW(OTHER)), b = page.locator(ROW('1/4|週一|19:00|張鈺君'));
  await a.locator('.names', { hasText: '名單 2 人' }).waitFor(); await b.locator('.names', { hasText: '名單 1 人' }).waitFor();
  assert.match(await page.textContent('#syncTitle'), /^2 個班/); assert.match(await page.textContent('#unmatched'), /1 筆/);
  if (SHOTS) await page.screenshot({ path: SHOTS + '/en-mac.png' });
  await page.click('#syncApply'); await state(a, 4); await state(b, 5); assert.equal(await page.isVisible('#sync'), false);
  await a.getByLabel('加一個名額').click(); await state(a, 5); assert.equal(await page.isVisible('#sync'), false);
  for (const [name, width, height] of [['phone', 390, 844], ['pad', 820, 1180], ['small', 320, 700]]) {
    await page.setViewportSize({ width, height });
    for (const view of ['classes', 'people']) {
      await page.click(`[data-view=${view}]`);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), name + view);
      if (view === 'classes') assert.deepEqual(await page.locator('.class').evaluateAll(list => list.filter(el => { // 同一列的文字不可互相重疊
        const boxes = [...el.querySelectorAll('time,b,.step,.strings,.info>*,.toggle')].map(x => x.getBoundingClientRect());
        return boxes.some((p, i) => boxes.slice(i + 1).some(q => p.left < q.right - 1 && q.left < p.right - 1 && p.top < q.bottom - 1 && q.top < p.bottom - 1));
      }).map(el => el.textContent)), [], name);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/en-${name}-${view}.png` });
      if (SHOTS && view === 'classes') await page.locator('.day').last().screenshot({ path: `${SHOTS}/winter-${name}.png` });
    }
  }
  assert.deepEqual(page.errors, []); await page.context().close();
});
test('名單：由班級帶入篩選、搜尋、展開、移除並釋出名額；特殊字元不執行', async () => {
  app.db.sql('truncate class_seats, class_seat_changes, class_seat_holds'); app.control.people = LIST();
  const page = await open('/admin/registrations/'), a = page.locator(ROW(OTHER));
  await page.click('#syncApply'); await state(a, 4);
  await a.locator('.names').click(); await page.locator('.person').first().waitFor(); assert.equal(await page.locator('.person').count(), 4);
  await page.fill('#search', '陳大文'); await page.locator('.open').click(); assert.match(await page.textContent('.more'), /想坐前面/); assert.match(await page.textContent('.more'), /1\/7/); assert.match(await page.textContent('.what'), /週四 19:00/);
  if (SHOTS) await page.screenshot({ path: SHOTS + '/en-phone-open.png' });
  await page.click('.trash'); assert.match(await page.textContent('#releaseText'), /釋出 1 個名額/); await page.click('#trashDialog [value=cancel]'); assert.equal(app.control.people.length, 8);
  await page.click('.trash'); await page.click('#trashDialog [value=ok]'); await page.locator('#toast', { hasText: '釋出 1 個名額' }).waitFor(); assert.equal(app.control.people.length, 7);
  await page.fill('#search', ''); await page.selectOption('#classFilter', ''); await page.selectOption('#type', 'test'); assert.equal(await page.locator('.person').count(), 1);
  await page.locator('.pick input').check(); await page.click('#trashSelected'); assert.equal(await page.isVisible('#releaseRow'), false); await page.click('#trashDialog [value=ok]'); await page.locator('#toast', { hasText: '已將 1 筆' }).waitFor();
  await page.selectOption('#type', '個人班'); assert.match(await page.textContent('.open strong'), /<img/); assert.equal(await page.locator('.list img').count(), 0);
  await page.click('[data-view=classes]'); await state(a, 5);
  app.control.peopleDown = true; const down = await open('/admin/registrations/'); await state(down.locator(ROW(OTHER)), 5); await down.click('[data-view=people]'); await down.locator('#peopleProblem', { hasText: '暫時無法讀取' }).waitFor(); app.control.peopleDown = false;
  assert.deepEqual([...page.errors, ...down.errors], []); await Promise.all([page.context().close(), down.context().close()]);
});
test('舊的班級名額網址轉到合併頁；管理中心只有一個入口', async () => {
  const page = await open('/admin/registrations/'); await page.goto(app.url + '/admin/classes/'); await page.waitForURL('**/admin/registrations/');
  await page.goto(app.url + '/admin/'); await page.locator('#app').waitFor(); assert.equal(await page.locator('.module').count(), 5);
  for (const [name, width, height] of [['phone', 390, 844], ['mac', 1440, 900]]) { await page.setViewportSize({ width, height }); assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)); if (SHOTS) await page.screenshot({ path: `${SHOTS}/hub-${name}.png` }); }
  await page.context().close();
});
