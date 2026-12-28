// node --test tests/expenses/api.test.mjs
import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { startDb } from './db.mjs';
import { createExpenseHandler } from '../../api/_lib/expense-handler.js';
import { signature, taipeiToday } from '../../api/_lib/expense-core.js';
import { supabaseRpc } from '../../api/_lib/expense-store.js';

process.env.ADMIN_SESSION_SECRET = 'x'.repeat(40);
let db, handler;
const cookie = (expires = Math.floor(Date.now() / 1000) + 600, secret = process.env.ADMIN_SESSION_SECRET) => {
  const v = expires + '.nonce';
  return '__Host-luby_admin_session=' + v + '.' + crypto.createHmac('sha256', secret).update(v).digest('base64url');
};
async function call(method, { body, query = {}, headers = {}, env = 'preview', h = handler } = {}) {
  process.env.VERCEL_ENV = env;
  const out = { headers: {} };
  const res = { setHeader: (k, v) => { out.headers[k] = v; }, status: s => { out.status = s; return res; }, json: b => { out.body = JSON.parse(JSON.stringify(b)); return out; } };
  await h({ method, query, body, headers: { host: 'x.test', origin: 'https://x.test', cookie: cookie(), ...headers } }, res);
  return out;
}
const post = (body, opt) => call('POST', { ...opt, body: { requestId: crypto.randomUUID(), ...body } });
const get = opt => call('GET', opt);
const today = taipeiToday();
const values = (o = {}) => ({ date: '2026-12-01', item: '運費', amount: 100, payment: '個人代墊', note: '', payee: '甲', ...o });
const add = async (o, opt) => { const r = await post({ action: 'saveExpense', values: values(o) }, opt); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body.state.rows.find(x => x.id && x.item === (o?.item || '運費')); };
const target = r => ({ ref: r.ref, signature: r.signature, payee: r.payee });

before(() => { db = startDb(); handler = createExpenseHandler(db.rpc); });
after(() => db?.stop());
beforeEach(() => db.sql(`truncate expense_ledgers, expense_entries, expense_reviews, expense_batches, expense_batch_items, expense_imports, expense_operations`));

// 舊 iPhone 的樣貌：數字編號、含／不含 createdAt、已核對、有效批次、已撤銷批次、固定支出
function legacy() {
  const a = { id: 1787400000001, createdAt: 1787400000001, date: '2026-09-01', item: '琴弦', amount: 1200, payment: '個人代墊', note: '含"引號"、\n換行' };
  const b = { id: 1787400000002, createdAt: 1787400000002, date: '2026-09-02', item: '廣告', amount: 3000, payment: '公司轉帳', note: '', updatedAt: 1787500000000 };
  const c = { id: 1787400000003, date: '2026-10-02', item: '耗材', amount: 500, payment: '個人代墊' };
  const d = { id: 1787400000004, createdAt: 1787400000004, date: '2026-10-03', item: '清潔', amount: 700, payment: '個人代墊', note: '' };
  const item = r => ({ ref: 'custom:' + r.id, date: r.date, item: r.item, amount: r.amount, payment: r.payment, signature: signature(r) });
  return {
    kind: 'device', custom: [a, b, c, d],
    seed: { baseMonthTotals: { 1: 1000, 2: 2000 }, augustBase: [{ date: '2026-08-05', item: '舊代墊', amount: 900, payment: '個人代墊' }], fixed: [['店租', 30000, '每月'], ['網域', 1200, '每年']] },
    ledger: {
      reviews: { ['custom:' + a.id]: { payee: '甲', signature: signature(a), reviewedAt: '2026-10-01T00:00:00.000Z' }, ['custom:' + c.id]: { payee: '甲', signature: signature(c), reviewedAt: '2026-10-05T00:00:00.000Z' } },
      batches: [
        { id: 'b-active', payee: '甲', date: '2026-10-10', reference: '12345', createdAt: '2026-10-10T00:00:00.000Z', total: 1200, items: [item(a)] },
        { id: 'b-revoked', payee: '甲', date: '2026-10-11', reference: '', createdAt: '2026-10-11T00:00:00.000Z', total: 500, items: [item(c)], revokedAt: '2026-10-12T00:00:00.000Z', undoReason: '誤標' }
      ]
    }
  };
}

test('未登入、過期、偽造與跨站請求一律拒絕，且不碰資料庫', async () => {
  const h = createExpenseHandler(() => assert.fail('不應呼叫資料庫'));
  for (const c of ['', cookie(1), cookie(undefined, 'y'.repeat(40))]) assert.equal((await get({ h, headers: { cookie: c } })).status, 401);
  assert.equal((await post({ action: 'saveExpense', values: values() }, { h, headers: { origin: 'https://evil.test' } })).status, 403);
  assert.equal((await post({ action: 'saveExpense', values: values() }, { h, headers: { origin: '' } })).status, 403);
  const r = await call('DELETE', { h });
  assert.equal(r.status, 405); assert.match(r.headers['Cache-Control'], /no-store/);
});

test('資料庫權限：公開金鑰與一般登入者完全無法存取，伺服器也不能繞過函式', () => {
  const tables = ['ledgers', 'entries', 'reviews', 'batches', 'batch_items', 'imports', 'operations'].map(t => 'expense_' + t);
  for (const role of ['anon', 'authenticated', 'service_role']) for (const t of tables) {
    assert.throws(() => db.sql(`select * from ${t}`, role), /permission denied/);
    assert.throws(() => db.sql(`delete from ${t}`, role), /permission denied/);
  }
  for (const role of ['anon', 'authenticated']) for (const f of [`expense_snapshot('production')`, `expense_revision('production')`, `expense_reset_preview()`,
    `expense_commit('production',0,gen_random_uuid(),'h','a','{}','{}')`]) assert.throws(() => db.sql(`select ${f}`, role), /permission denied/);
  assert.equal(db.sql(`select count(*) from pg_class where relname like 'expense\\_%' and relkind='r' and not relrowsecurity`), '0');
});

test('migration 可重複執行且不動既有資料', async () => {
  await add(); db.migrate();
  assert.equal((await get()).body.state.rows.length, 1);
});

test('Supabase 專案鎖定：指向其他專案或缺金鑰時停止', async () => {
  const real = globalThis.fetch; const urls = [];
  globalThis.fetch = async (url) => { urls.push(url); return new Response(JSON.stringify({ code: 'PGRST202' }), { status: 404 }); };
  try {
    delete process.env.SUPABASE_SECRET_KEY; delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    await assert.rejects(supabaseRpc('x', {}), { code: 'not_ready' });
    process.env.SUPABASE_SECRET_KEY = 'sb_secret_dummy'; process.env.SUPABASE_URL = 'https://other.supabase.co';
    await assert.rejects(supabaseRpc('x', {}), { code: 'not_ready' });
    assert.equal(urls.length, 0);
    delete process.env.SUPABASE_URL;
    await assert.rejects(supabaseRpc('x', {}), /尚未建立/);
    assert.deepEqual(urls, ['https://afsowcntqlimbtyfnceu.supabase.co/rest/v1/rpc/x']);
  } finally { globalThis.fetch = real; delete process.env.SUPABASE_SECRET_KEY; delete process.env.SUPABASE_URL; }
});

test('正式與 Preview 帳本隔離；未知環境不會落到正式帳務', async () => {
  await add({ item: '測試' });
  assert.equal((await get({ env: 'production' })).body.state.rows.length, 0);
  assert.equal((await get({ env: '' })).body.preview, true);
  await add({ item: '正式' }, { env: 'production' });
  assert.equal((await post({ action: 'resetPreview' }, { env: 'production' })).status, 403);
  assert.equal((await post({ action: 'loadDemo' }, { env: 'production' })).status, 403);
  assert.equal((await post({ action: 'import', source: { kind: 'csv', custom: [] } }, { env: 'production' })).status, 400);
  assert.equal((await post({ action: 'resetPreview' })).body.state.rows.length, 0);
  assert.deepEqual((await get({ env: 'production' })).body.state.rows.map(r => r.item), ['正式']);
});

test('支出新增、編輯、刪除；刪除只做標記', async () => {
  const r = await add();
  assert.equal(r.status, 'pending');
  const edited = (await post({ action: 'saveExpense', ref: r.ref, signature: r.signature, values: values({ amount: 250, note: '改' }) })).body.state.rows[0];
  assert.deepEqual([edited.amount, edited.note, edited.id, edited.createdAt, edited.status], [250, '改', r.id, r.createdAt, 'pending']);
  const s = (await post({ action: 'deleteExpense', ref: r.ref, signature: edited.signature })).body.state;
  assert.equal(s.rows.length, 0); assert.equal(s.deleted[0].amount, 250);
  for (const bad of [{ amount: 1.5 }, { amount: 0 }, { amount: '5' }, { date: '2026-02-30' }, { item: ' ' }, { payment: '現金' }, { payee: '' }]) {
    assert.equal((await post({ action: 'saveExpense', values: values(bad) })).status, 400, JSON.stringify(bad));
  }
});

test('兩台裝置編輯同一筆：後送出者被擋下，不覆蓋', async () => {
  const r = await add();
  const edit = amount => post({ action: 'saveExpense', ref: r.ref, signature: r.signature, values: values({ amount }) });
  const results = await Promise.all([edit(111), edit(222)]);
  assert.deepEqual(results.map(x => x.status).sort(), [200, 409]);
  const winner = results.find(x => x.status === 200).body.state.rows[0].amount;
  assert.equal((await get()).body.state.rows[0].amount, winner);
  assert.equal((await post({ action: 'deleteExpense', ref: r.ref, signature: r.signature })).status, 409);
});

test('多裝置同時新增不同支出：全部保留', async () => {
  const results = await Promise.all([1, 2, 3, 4, 5].map(i => post({ action: 'saveExpense', values: values({ item: '同時' + i }) })));
  assert.deepEqual(results.map(r => r.status), [200, 200, 200, 200, 200]);
  assert.equal((await get()).body.state.rows.length, 5);
});

test('斷線重送同一操作只記一次；編號重用但內容不同則拒絕', async () => {
  const body = { action: 'saveExpense', requestId: crypto.randomUUID(), values: values() };
  const [a, b] = await Promise.all([call('POST', { body }), call('POST', { body })]);
  assert.deepEqual([a.status, b.status], [200, 200]);
  assert.equal((await call('POST', { body })).body.replayed, true);
  assert.equal((await get()).body.state.rows.length, 1);
  assert.equal((await call('POST', { body: { ...body, values: values({ amount: 9 }) } })).status, 409);
});

test('同一筆代墊不會被兩台裝置重複報銷；撤銷後可再報銷並保留紀錄', async () => {
  const r = await add();
  const pay = () => post({ action: 'reimburse', targets: [target(r)], date: today, reference: '99999' });
  const results = await Promise.all([pay(), pay()]);
  assert.deepEqual(results.map(x => x.status).sort(), [200, 409]);
  let s = (await get()).body.state;
  assert.equal(s.ledger.batches.length, 1); assert.equal(s.rows[0].status, 'paid');
  assert.equal((await post({ action: 'deleteExpense', ref: r.ref, signature: r.signature })).status, 409);
  assert.equal((await post({ action: 'saveExpense', ref: r.ref, signature: r.signature, values: values({ amount: 5 }) })).status, 409);
  const batchId = s.ledger.batches[0].id;
  assert.equal((await post({ action: 'undo', batchId, reason: '' })).status, 400);
  assert.equal((await post({ action: 'undo', batchId, reason: '誤標' })).status, 200);
  assert.equal((await post({ action: 'undo', batchId, reason: '再一次' })).status, 409);
  assert.equal((await pay()).status, 200);
  s = (await get()).body.state;
  assert.equal(s.ledger.batches.length, 2);
  const old = s.ledger.batches.find(b => b.id === batchId);
  assert.equal(old.undoReason, '誤標'); assert.equal(old.items[0].amount, 100); assert.ok(old.revokedAt);
});

test('資料庫本身也拒絕重複報銷與過期版本', async () => {
  const r = await add(); await post({ action: 'reimburse', targets: [target(r)], date: today });
  const commit = (rev, changes) => db.rpc('expense_commit', { p_scope: 'preview', p_expected_revision: rev, p_request_id: crypto.randomUUID(), p_request_hash: 'h', p_action: 't', p_detail: {}, p_changes: changes });
  assert.equal((await commit(1, {})).status, 'stale');
  const data = { id: 'dup', payee: '甲', date: today, total: 100, items: [{ ref: r.ref, amount: 100 }] };
  await assert.rejects(commit(2, { insertBatches: [{ data }] }), { sqlstate: '23505' });
  await assert.rejects(commit(2, { deleteEntries: [r.ref] }), /reimbursed/);
  const s = (await get()).body; assert.equal(s.revision, 2); assert.equal(s.state.ledger.batches.length, 1);
});

test('報銷規則：不同代墊人、日期早於支出、未來日期、已變更資料', async () => {
  const a = await add({ item: 'A' }), b = await add({ item: 'B', payee: '乙' });
  const pay = (targets, date = today) => post({ action: 'reimburse', targets, date });
  assert.equal((await pay([target(a), target(b)])).status, 400);
  assert.equal((await pay([target(a)], '2026-11-30')).status, 400);
  assert.equal((await pay([target(a)], '2099-01-01')).status, 400);
  assert.equal((await pay([target(a), target(a)])).status, 400);
  assert.equal((await pay([{ ...target(a), payee: '乙' }])).status, 409);
});

test('舊資料匯入：逐筆一致、狀態不變、原始內容留存', async () => {
  const source = legacy();
  const check = await call('POST', { body: { action: 'checkImport', source } });
  assert.equal(check.body.report.entries.added, 4); assert.equal(check.body.report.entries.total, 5400);
  assert.deepEqual(check.body.report.entries.months, { '2026-09': 4200, '2026-10': 1200 });
  assert.equal((await get()).body.state.rows.length, 0, '核對階段不可寫入');
  const r = await post({ action: 'import', source, device: 'iPhone' });
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.verification.ok, true);
  const s = r.body.state;
  assert.deepEqual([...s.custom].sort((x, y) => x.id - y.id), source.custom);
  assert.deepEqual(s.ledger.reviews, source.ledger.reviews);
  assert.deepEqual([...s.ledger.batches].sort((x, y) => x.id.localeCompare(y.id)), source.ledger.batches);
  assert.deepEqual(s.seed, source.seed);
  assert.deepEqual(Object.fromEntries(s.rows.map(x => [x.item, x.status])), { 舊代墊: 'review', 琴弦: 'paid', 廣告: 'company', 耗材: 'pending', 清潔: 'review' });
  assert.deepEqual(JSON.parse(db.sql('select payload from expense_imports')), source);
});

test('重複匯入不重複；雲端編輯、刪除、撤銷後再匯入不會還原或覆蓋', async () => {
  const source = legacy();
  const results = await Promise.all([post({ action: 'import', source }), post({ action: 'import', source })]);
  assert.deepEqual(results.map(r => r.status), [200, 200]);
  let s = (await get()).body.state;
  assert.equal(s.custom.length, 4); assert.equal(s.ledger.batches.length, 2);
  const row = n => s.rows.find(r => r.item === n);
  await post({ action: 'saveExpense', ref: row('廣告').ref, signature: row('廣告').signature, values: values({ item: '廣告', amount: 3333, payment: '公司轉帳' }) });
  await post({ action: 'deleteExpense', ref: row('清潔').ref, signature: row('清潔').signature });
  await post({ action: 'undo', batchId: 'b-active', reason: '測試' });
  const again = await post({ action: 'import', source });
  assert.equal(again.status, 200); assert.equal(again.body.report.complete, true); assert.equal(again.body.verification.ok, true);
  s = (await get()).body.state;
  assert.equal(s.custom.length, 3); assert.equal(row('廣告').amount, 3333); assert.ok(s.ledger.batches.find(b => b.id === 'b-active').revokedAt);
  assert.equal(db.sql('select count(*) from expense_imports'), '1');
});

test('同編號不同內容、格式異常、重複編號、批次金額不符：整批不寫入', async () => {
  await post({ action: 'import', source: legacy() });
  const before = (await get()).body;
  const cases = [s => { s.custom[0].amount = 1; }, s => { s.custom.push({ ...s.custom[1], id: 9, amount: 1.5 }); }, s => { s.custom.push({ id: 7, ...values(), x: 1 }, { ...values(), id: 7 }); },
    s => { s.ledger.batches[0].total = 1; }, s => { s.seed.fixed[0][1] = 1; }, s => { s.ledger.batches.push({ ...s.ledger.batches[0], id: 'other' }); }];
  for (const change of cases) {
    const s = legacy(); s.custom.push({ id: 5, date: '2026-11-01', item: '新', amount: 10, payment: '公司轉帳' }); change(s);
    const r = await post({ action: 'import', source: s });
    assert.equal(r.status, 409, change.toString()); assert.equal(r.body.code, 'import_blocked');
  }
  assert.deepEqual((await get()).body, before);
});

test('不同裝置的相同內容須由使用者決定；選擇略過後不再詢問', async () => {
  await add({ item: '運費', amount: 100 });
  const source = { kind: 'device', custom: [{ id: 1, date: '2026-12-01', item: '運費', amount: 100, payment: '個人代墊', note: '' }, { id: 2, date: '2026-12-01', item: '電費', amount: 50, payment: '公司轉帳' }] };
  assert.equal((await post({ action: 'import', source })).body.code, 'import_decision');
  assert.equal((await get()).body.state.rows.length, 1);
  const r = await post({ action: 'import', source, duplicates: 'skip' });
  assert.equal(r.body.verification.ok, true); assert.equal(r.body.state.rows.length, 2); assert.ok(r.body.state.knownRefs.includes('custom:1'));
  assert.equal((await post({ action: 'import', source })).body.report.complete, true);
});

test('CSV：同檔重複匯入不增加，檔內真正相同的兩筆都保留', async () => {
  const row = { date: '2026-12-01', item: '郵資', amount: 28, payment: '公司轉帳', note: '' }, source = { kind: 'csv', custom: [row, row] };
  assert.equal((await post({ action: 'import', source })).body.state.rows.length, 2);
  assert.equal((await post({ action: 'import', source })).body.state.rows.length, 2);
});

test('雲端完整備份可還原到空帳本', async () => {
  await post({ action: 'import', source: legacy() });
  const { custom, seed, ledger, rows } = (await get()).body.state;
  await post({ action: 'resetPreview' });
  const r = await post({ action: 'import', source: { kind: 'backup', custom, seed, ledger } });
  assert.equal(r.body.verification.ok, true);
  const plain = l => l.map(x => [x.ref, x.status, x.amount]).sort();
  assert.deepEqual(plain(r.body.state.rows), plain(rows));
});

test('輪詢：沒有變更時不重傳資料', async () => {
  await add(); const { revision } = (await get()).body;
  assert.equal((await get({ query: { since: String(revision) } })).body.unchanged, true);
  await add({ item: '新' });
  assert.equal((await get({ query: { since: String(revision) } })).body.state.rows.length, 2);
});
