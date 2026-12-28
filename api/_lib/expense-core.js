// 公司支出的帳務規則。只做計算，不連線；資料庫存取在 expense-store.js。
import crypto from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

const PAYMENTS = ['公司轉帳', '個人代墊'];
export const OWNER = '店長（黃彥陸）';

export class ExpenseError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
const invalid = message => new ExpenseError(400, 'invalid', message);
const conflict = message => new ExpenseError(409, 'conflict', message);

export const taipeiToday = (now = new Date()) => new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit'
}).format(now);
export function validDate(v) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const t = new Date(v + 'T00:00:00Z');
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === v;
}
const isObject = v => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const sum = list => list.reduce((n, r) => n + Number(r.amount || 0), 0);
const validAmount = v => Number.isSafeInteger(v) && v > 0;

function stable(v) {
  if (Array.isArray(v)) return '[' + v.map(x => stable(x ?? null)).join(',') + ']';
  if (isObject(v)) return '{' + Object.keys(v).filter(k => v[k] !== undefined).sort().map(k => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}';
  return JSON.stringify(v ?? null);
}
export const sha256 = v => crypto.createHash('sha256').update(stable(v)).digest('hex');

// 與舊版瀏覽器相同的簽章格式，舊核對與報銷批次才能繼續對應
export const signature = r => JSON.stringify([String(r.date), String(r.item), Number(r.amount), String(r.payment), r.updatedAt ?? null]);
const activeBatch = (ref, ledger) => ledger.batches.find(b => !b.revokedAt && b.items.some(i => i.ref === ref));

export function statusOf(r, ledger) {
  const b = activeBatch(r.ref, ledger);
  if (b) return { status: b.items.find(i => i.ref === r.ref).signature === signature(r) ? 'paid' : 'conflict', payee: b.payee, batchId: b.id };
  if (r.payment === '公司轉帳') return { status: 'company', payee: '' };
  const reviewed = ledger.reviews[r.ref];
  if (reviewed?.signature === signature(r) && reviewed.payee) return { status: 'pending', payee: reviewed.payee };
  if (r.payment === '個人代墊' && r.advanceReviewed === true && String(r.advanceBy || '').trim()) return { status: 'pending', payee: r.advanceBy };
  return { status: 'review', payee: reviewed?.payee || r.advanceBy || '' };
}
function buildRows(custom, seed, ledger) {
  return [
    ...(seed?.augustBase || []).map((r, i) => ({ ...r, ref: 'base:' + String(r.id ?? i), base: true })),
    ...custom.map(r => ({ ...r, ref: 'custom:' + String(r.id) }))
  ].map(r => ({ ...r, ...statusOf(r, ledger), signature: signature(r) }));
}

export function toState(snapshot) {
  const custom = snapshot.entries.filter(e => !e.deletedAt).map(e => e.data);
  const ledger = {
    reviews: Object.fromEntries(snapshot.reviews.map(r => [r.ref, r.data])),
    batches: snapshot.batches.map(b => b.data)
  };
  const seed = snapshot.seed || { baseMonthTotals: {}, augustBase: [], fixed: [] };
  return { custom, ledger, seed, rows: buildRows(custom, seed, ledger) };
}
export function publicState(snapshot) {
  return {
    ...toState(snapshot),
    deleted: snapshot.entries.filter(e => e.deletedAt).map(e => ({ ...e.data, deletedAt: e.deletedAt })),
    knownRefs: [...snapshot.entries.map(e => e.ref), ...snapshot.skippedRefs]
  };
}

/* ---------- 日常操作 ---------- */
const text = (v, max, label) => {
  const s = String(v ?? '').trim();
  if (s.length > max) throw invalid(label + '最多 ' + max + ' 個字。');
  return s;
};
const CHANGED = '這筆支出已在另一台裝置修改，尚未儲存你的內容。';

function saveExpense(snapshot, body, ctx) {
  const v = isObject(body.values) ? body.values : {};
  const values = {
    date: String(v.date || ''), item: text(v.item, 200, '支出項目'), amount: v.amount,
    payment: v.payment, note: text(v.note, 5000, '備註')
  };
  const personal = values.payment === '個人代墊', payee = text(v.payee, 80, '代墊人');
  if (!validDate(values.date) || !values.item || !validAmount(values.amount) || !PAYMENTS.includes(values.payment) || (personal && !payee)) {
    throw invalid('請確認日期、支出項目、金額與代墊人。');
  }
  const now = ctx.now.getTime();
  if (!body.ref) {
    const data = { id: ctx.requestId, createdAt: now, ...values, advanceBy: personal ? payee : '', advanceReviewed: personal };
    return { changes: { insertEntries: [{ ref: 'custom:' + data.id, data }] }, detail: { ref: 'custom:' + data.id, after: data } };
  }
  const entry = snapshot.entries.find(e => e.ref === body.ref);
  if (!entry || entry.deletedAt) throw conflict('這筆支出已在另一台裝置刪除，尚未儲存你的內容。');
  const current = toState(snapshot).rows.find(r => r.ref === body.ref);
  if (current.signature !== body.signature) throw conflict(CHANGED);
  if (['paid', 'conflict'].includes(current.status)) throw conflict('已報銷的支出須先撤銷報銷標記，才能修改。');
  // 已核對者維持待報銷；舊的待核對支出編輯後仍待核對
  const data = {
    ...entry.data, ...values, advanceBy: personal ? payee : '',
    advanceReviewed: personal && current.status !== 'review',
    updatedAt: Math.max(now, Number(entry.data.updatedAt || 0) + 1)
  };
  return { changes: { updateEntries: [{ ref: body.ref, data }] }, detail: { ref: body.ref, before: entry.data, after: data } };
}

function deleteExpense(snapshot, body) {
  const entry = snapshot.entries.find(e => e.ref === body.ref);
  if (!entry || entry.deletedAt) throw conflict('這筆支出已在另一台裝置刪除。');
  const row = toState(snapshot).rows.find(r => r.ref === body.ref);
  if (row.signature !== body.signature) throw conflict('這筆支出已在另一台裝置修改，未刪除；請確認最新內容。');
  if (row.batchId) throw conflict('已報銷支出不可刪除，請先撤銷。');
  return { changes: { deleteEntries: [body.ref] }, detail: { ref: body.ref, before: entry.data } };
}

function pickTargets(rows, targets, check) {
  if (!Array.isArray(targets) || !targets.length || targets.length > 1000) throw invalid('請選擇支出。');
  if (new Set(targets.map(t => t?.ref)).size !== targets.length) throw invalid('選取的支出重複。');
  return targets.map(t => {
    const r = rows.find(x => x.ref === t?.ref);
    if (!r || r.signature !== t.signature || !check(r, t)) throw conflict('資料已在另一台裝置變更，請關閉後重新選取。');
    return r;
  });
}
function makeBatch(entries, payee, body, ctx) {
  const date = String(body.date || '');
  if (!validDate(date) || date > taipeiToday(ctx.now) || entries.some(x => date < String(x.date))) {
    throw invalid('請確認匯款日不早於支出日期，且不得晚於今天。');
  }
  const total = sum(entries);
  if (!validAmount(total)) throw invalid('報銷金額異常。');
  return {
    id: ctx.requestId, payee, date, reference: text(body.reference, 200, '匯款備註'), createdAt: ctx.now.toISOString(), total,
    items: entries.map(r => ({ ref: r.ref, date: r.date, item: r.item, amount: Number(r.amount), payment: r.payment, signature: r.signature }))
  };
}
function review(snapshot, body, ctx) {
  const payee = text(body.payee, 80, '代墊人');
  if (!payee || !['pending', 'paid'].includes(body.decision)) throw invalid('請輸入代墊人與核對結果。');
  const entries = pickTargets(toState(snapshot).rows, body.targets, r => r.status === 'review' && r.payment === '個人代墊');
  const changes = { setReviews: entries.map(r => ({ ref: r.ref, data: { payee, signature: r.signature, reviewedAt: ctx.now.toISOString() } })) };
  if (body.decision === 'paid') changes.insertBatches = [{ data: makeBatch(entries, payee, body, ctx) }];
  return { changes, detail: { payee, decision: body.decision, refs: entries.map(r => r.ref) } };
}
function reimburse(snapshot, body, ctx) {
  const entries = pickTargets(toState(snapshot).rows, body.targets, (r, t) => r.status === 'pending' && r.payee === t.payee);
  if (new Set(entries.map(r => r.payee)).size !== 1) throw invalid('不同代墊人請分開報銷。');
  const data = makeBatch(entries, entries[0].payee, body, ctx);
  return { changes: { insertBatches: [{ data }] }, detail: { batchId: data.id, total: data.total } };
}
function undo(snapshot, body, ctx) {
  const undoReason = text(body.reason, 200, '撤銷原因');
  if (!undoReason) throw invalid('請輸入撤銷原因。');
  const b = snapshot.batches.find(x => x.id === body.batchId);
  if (!b || b.data.revokedAt) throw conflict('此筆報銷已被撤銷。');
  return { changes: { revokeBatches: [{ id: b.id, revokedAt: ctx.now.toISOString(), undoReason }] }, detail: { batchId: b.id, undoReason } };
}

/* ---------- 舊資料匯入 ---------- */
const contentKey = r => stable([r.date, r.item, r.amount, r.payment, String(r.note || '')]);
const monthTotals = list => {
  const out = {};
  for (const r of list) { const m = String(r.date).slice(0, 7); out[m] = (out[m] || 0) + Number(r.amount); }
  return out;
};
const seedIsEmpty = s => !s || (!s.fixed?.length && !s.augustBase?.length && !Object.keys(s.baseMonthTotals || {}).length);

function normalizeSource(input) {
  if (!isObject(input) || !Array.isArray(input.custom)) throw invalid('備份格式不正確，未匯入任何資料。');
  const ledger = input.ledger ?? { reviews: {}, batches: [] };
  if (!isObject(ledger) || !isObject(ledger.reviews) || !Array.isArray(ledger.batches)) throw invalid('報銷紀錄格式不正確，未匯入任何資料。');
  const seed = input.seed ?? null;
  if (seed && (!isObject(seed) || !Array.isArray(seed.fixed ?? []) || !Array.isArray(seed.augustBase ?? []) || !isObject(seed.baseMonthTotals ?? {}))) {
    throw invalid('固定支出格式不正確，未匯入任何資料。');
  }
  let custom = input.custom;
  if (input.kind === 'csv') {
    // CSV 沒有編號：用內容加出現順序產生固定編號，同一檔案重複匯入會得到相同編號
    const seen = new Map();
    custom = custom.map(({ date, item, amount, payment, note }) => {
      const row = { date, item, amount, payment, note: String(note || '') }, hash = sha256(row).slice(0, 24);
      const n = (seen.get(hash) || 0) + 1; seen.set(hash, n);
      return { id: 'csv-' + hash + '-' + n, ...row };
    });
  }
  return {
    custom, ledger: { reviews: ledger.reviews, batches: ledger.batches },
    seed: seedIsEmpty(seed) ? null : { baseMonthTotals: seed.baseMonthTotals || {}, augustBase: seed.augustBase || [], fixed: seed.fixed || [] }
  };
}

// 比對來源與雲端。任何不一致或格式問題都列入 issues；有 issues 就整批不寫入。
export function planImport(snapshot, input, duplicates) {
  const source = normalizeSource(input);
  const issues = [], warnings = [];
  const changes = { insertEntries: [], setReviews: [], insertBatches: [] };
  const cloudEntries = new Map(snapshot.entries.map(e => [e.ref, e]));
  const skippedBefore = new Set(snapshot.skippedRefs);
  const cloudContent = new Set([...snapshot.entries.filter(e => !e.deletedAt).map(e => e.data), ...(snapshot.seed?.augustBase || [])].map(contentKey));
  const same = (raw, saved) => isDeepStrictEqual(raw, saved.legacyRaw) || isDeepStrictEqual(raw, saved.data);
  const seen = new Set(), suspected = [];
  let present = 0;

  source.custom.forEach((r, i) => {
    const label = '支出第 ' + (i + 1) + ' 筆' + (isObject(r) && r.item ? '（' + r.item + '）' : '');
    if (!isObject(r) || r.id === undefined || r.id === null || r.id === '' || typeof r.date !== 'string' || !validDate(r.date)
      || typeof r.item !== 'string' || !r.item.trim() || !validAmount(r.amount) || !PAYMENTS.includes(r.payment)) {
      issues.push(label + '：欄位不完整或格式異常'); return;
    }
    const ref = 'custom:' + String(r.id);
    if (seen.has(ref)) { issues.push(label + '：編號與另一筆重複'); return; }
    seen.add(ref);
    // 早期版本曾把日期固定存成 2026-08-22；不自動改帳，只提示實際登記日
    const stamp = Number(r.createdAt || r.id);
    if (r.date === '2026-08-22' && !r.createdAt && stamp >= 1787374784000 && taipeiToday(new Date(stamp)) !== r.date) {
      warnings.push(label + '：日期可能受舊版錯誤影響，登記日為 ' + taipeiToday(new Date(stamp)) + '，匯入後請確認');
    }
    const saved = cloudEntries.get(ref);
    if (saved) {
      if (same(r, saved)) present += 1; else issues.push(label + '：雲端已有相同編號但內容不同，為避免覆蓋已停止');
    } else if (skippedBefore.has(ref)) present += 1;
    else if (cloudContent.has(contentKey(r))) suspected.push({ ref, row: r });
    else changes.insertEntries.push({ ref, data: r, legacyRaw: r });
  });
  const suspectedAdded = duplicates === 'import' ? suspected : [];
  changes.insertEntries.push(...suspectedAdded.map(({ ref, row }) => ({ ref, data: row, legacyRaw: row })));
  const skippedRefs = duplicates === 'skip' ? suspected.map(s => s.ref) : [];

  if (source.seed) {
    if (!snapshot.seed) changes.seed = source.seed;
    else if (!isDeepStrictEqual(source.seed, snapshot.seed)) issues.push('固定支出或期初資料與雲端不同，為避免覆蓋已停止');
  }

  const cloudReviews = new Map(snapshot.reviews.map(r => [r.ref, r]));
  let reviewsPresent = 0;
  for (const [ref, data] of Object.entries(source.ledger.reviews)) {
    const saved = cloudReviews.get(ref);
    if (!isObject(data)) issues.push('核對紀錄 ' + ref + '：格式異常');
    else if (!saved) changes.setReviews.push({ ref, data, legacyRaw: data });
    else if (same(data, saved)) reviewsPresent += 1;
    else issues.push('核對紀錄 ' + ref + '：與雲端不同，為避免覆蓋已停止');
  }

  const cloudBatches = new Map(snapshot.batches.map(b => [b.id, b]));
  const activeRefs = new Set(snapshot.batches.filter(b => !b.data.revokedAt).flatMap(b => b.data.items.map(i => i.ref)));
  const knownRefs = new Set([...cloudEntries.keys(), ...seen,
    ...[snapshot.seed, source.seed].flatMap(s => (s?.augustBase || []).map((r, i) => 'base:' + String(r.id ?? i)))]);
  const batchIds = new Set();
  let batchesPresent = 0;
  source.ledger.batches.forEach((b, i) => {
    const label = '報銷批次第 ' + (i + 1) + ' 批';
    const items = isObject(b) && Array.isArray(b.items) ? b.items : [];
    if (!isObject(b) || !b.id || typeof b.id !== 'string' || !b.payee || !validDate(String(b.date)) || !items.length
      || items.some(x => !isObject(x) || typeof x.ref !== 'string' || !validAmount(x.amount)) || new Set(items.map(x => x.ref)).size !== items.length
      || sum(items) !== b.total || batchIds.has(b.id)) { issues.push(label + '：格式或金額合計異常'); return; }
    batchIds.add(b.id);
    const saved = cloudBatches.get(b.id);
    if (saved) {
      if (same(b, saved)) batchesPresent += 1; else issues.push(label + '：與雲端不同，為避免覆蓋已停止');
      return;
    }
    if (!b.revokedAt) for (const x of items) {
      if (activeRefs.has(x.ref)) issues.push(label + '：「' + x.item + '」已在另一個有效的報銷批次');
      activeRefs.add(x.ref);
    }
    if (items.some(x => skippedRefs.includes(x.ref))) issues.push(label + '：包含疑似重複的支出，不能略過，請選擇保留兩筆');
    if (items.some(x => !knownRefs.has(x.ref))) warnings.push(label + '：有明細找不到原支出，批次內容仍會完整保留');
    changes.insertBatches.push({ data: b, legacyRaw: b });
  });

  const valid = issues.length ? source.custom.filter(r => isObject(r) && validAmount(r.amount)) : source.custom;
  const report = {
    entries: { source: source.custom.length, total: sum(valid), months: monthTotals(valid), added: changes.insertEntries.length, present, suspected: suspected.length, skipped: skippedRefs.length },
    reviews: { source: Object.keys(source.ledger.reviews).length, added: changes.setReviews.length, present: reviewsPresent },
    batches: { source: source.ledger.batches.length, added: changes.insertBatches.length, present: batchesPresent },
    fixed: { source: source.seed?.fixed.length || 0, added: changes.seed ? changes.seed.fixed.length : 0 },
    suspectedItems: suspected.slice(0, 20).map(({ row }) => row.date + ' ' + row.item + ' NT$' + row.amount),
    issues: issues.slice(0, 50), issueCount: issues.length, warnings, skippedRefs
  };
  const pending = changes.insertEntries.length + skippedRefs.length + changes.setReviews.length + changes.insertBatches.length + (changes.seed ? 1 : 0);
  report.needsDecision = suspected.length > 0 && !['skip', 'import'].includes(duplicates);
  report.complete = !issues.length && !pending && !report.needsDecision;
  return { source, changes, report };
}

// 寫入後重新讀取雲端，逐筆與來源比對
export function verifyImport(snapshot, source) {
  const entries = new Map(snapshot.entries.map(e => [e.ref, e])), skipped = new Set(snapshot.skippedRefs);
  const reviews = new Map(snapshot.reviews.map(r => [r.ref, r])), batches = new Map(snapshot.batches.map(b => [b.id, b]));
  const kept = (raw, saved) => Boolean(saved) && (isDeepStrictEqual(raw, saved.legacyRaw) || isDeepStrictEqual(raw, saved.data));
  const rows = source.custom.filter(r => !skipped.has('custom:' + String(r.id)));
  const matched = rows.filter(r => kept(r, entries.get('custom:' + String(r.id))));
  const result = {
    entries: matched.length, expectedEntries: rows.length, total: sum(matched), expectedTotal: sum(rows),
    reviews: Object.entries(source.ledger.reviews).every(([ref, data]) => kept(data, reviews.get(ref))),
    batches: source.ledger.batches.every(b => kept(b, batches.get(b.id))),
    seed: !source.seed || isDeepStrictEqual(source.seed, snapshot.seed)
  };
  result.ok = result.entries === result.expectedEntries && result.total === result.expectedTotal && result.reviews && result.batches && result.seed;
  return result;
}

function importLegacy(snapshot, body, ctx) {
  if (body.source?.kind === 'csv' && ctx.scope !== 'preview') throw invalid('CSV 只能匯入 Preview；正式搬移請使用裝置資料或完整備份。');
  const { source, changes, report } = planImport(snapshot, body.source, body.duplicates);
  if (report.issueCount) throw new ExpenseError(409, 'import_blocked', '核對未通過，未匯入任何資料：' + report.issues[0]);
  if (report.needsDecision) throw new ExpenseError(409, 'import_decision', '請先決定如何處理疑似重複的支出。');
  if (report.complete) return { changes: null, source, report };
  // 保存原始輸入，而不是整理後的版本
  changes.import = { sha256: sha256(body.source), device: text(body.device, 200, '裝置名稱'), payload: body.source, report };
  return { changes, source, report, detail: { sha256: changes.import.sha256, added: report.entries.added } };
}

function loadDemo(snapshot, body, ctx) {
  if (ctx.scope !== 'preview') throw new ExpenseError(403, 'forbidden', '只有 Preview 可以載入測試資料。');
  if (snapshot.entries.length || snapshot.batches.length || snapshot.reviews.length || snapshot.seed) throw conflict('Preview 已有資料，請先清空測試資料。');
  const date = taipeiToday(ctx.now).slice(0, 7) + '-01';
  const rows = [['門市清潔用品', 1250, '個人代墊', OWNER, true], ['廣告費', 8000, '個人代墊', OWNER, true], ['活動耗材', 3600, '個人代墊', '測試員工', true],
    ['歷史代墊－運費', 850, '個人代墊', '', false], ['吉他進貨', 30000, '公司轉帳', '', false]];
  return { changes: {
    seed: { baseMonthTotals: {}, augustBase: [], fixed: [['測試－店租', 20000, '每月'], ['測試－網域', 1200, '每年']] },
    insertEntries: rows.map(([item, amount, payment, advanceBy, advanceReviewed], i) => {
      const data = { id: ctx.requestId + '-' + i, date, item, amount, payment, advanceBy, advanceReviewed, note: 'Preview 示意資料' };
      return { ref: 'custom:' + data.id, data };
    })
  }, detail: {} };
}

export const ACTIONS = { saveExpense, deleteExpense, review, reimburse, undo, import: importLegacy, loadDemo };
