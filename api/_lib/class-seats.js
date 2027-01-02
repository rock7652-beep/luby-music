import crypto from 'node:crypto';
import '../../assets/class-schedule.js';
import { hasSameOrigin, hasValidAdminSession, noStoreJson } from './admin-session.js';

const currentScope = () => process.env.VERCEL_ENV === 'production' ? 'production' : 'preview';
const findClass = key => globalThis.LUBY_CLASSES.find(c => globalThis.LUBY_CLASS_KEY(c) === key);

const labelOf = c => `${c.day} ${c.time} ${c.name}（${c.teacher}）`;

// 報名送出前先扣名額。名額服務中斷時沿用班表預設值，不讓報名整個停擺。
export async function reserveSeat(rpc, body, timeout = 4000) {
  const key = globalThis.LUBY_CLASS_KEY({ startDate: body.classStartDate, day: body.classDay, time: body.classTime, teacher: body.classTeacher });
  const target = findClass(key), none = async () => {};
  if (!target) return { full: false, seats: null, release: none };
  const person = crypto.createHmac('sha256', process.env.ADMIN_SESSION_SECRET || 'luby')
    .update(String(body.phone) + '|' + String(body.name).replace(/\s+/g, '')).digest('hex');
  const common = { p_scope: currentScope(), p_key: key, p_label: labelOf(target) };
  let timer;
  try {
    const result = await Promise.race([
      rpc('class_seats_reserve', { ...common, p_default: target.seats ?? globalThis.LUBY_DEFAULT_SEATS, p_person: person }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), timeout); })
    ]);
    return {
      full: result.status === 'full', seats: result.seats,
      // 只還回這次請求扣的名額
      release: result.status !== 'ok' ? none : () => rpc('class_seats_release', { ...common, p_person: person })
        .catch(() => console.error('class seat release failed'))
    };
  } catch {
    console.error('class seats unavailable');
    return { full: target.seats === 0, seats: null, release: none };
  } finally { clearTimeout(timer); }
}

// rpc 由外部傳入，測試可接上隔離的 PostgreSQL
export function createClassSeatsHandler(rpc) {
  return async function handler(req, res) {
    try {
      const scope = currentScope();
      const list = async extra => noStoreJson(res, 200, { ok: true, preview: scope === 'preview', seats: await rpc('class_seats_list', { p_scope: scope }), ...extra });
      if (req.method === 'GET') return await list();
      if (req.method !== 'POST') {
        res.setHeader('Allow', 'GET, POST');
        return noStoreJson(res, 405, { ok: false, error: 'Method not allowed' });
      }
      if (!hasValidAdminSession(req)) return noStoreJson(res, 401, { ok: false, code: 'login', error: '請先登入管理後台' });
      if (!hasSameOrigin(req)) return noStoreJson(res, 403, { ok: false, code: 'forbidden', error: '來源驗證失敗' });
      let body;
      try { body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body; } catch { body = null; }
      const items = Array.isArray(body?.items) ? body.items : [];
      if (!items.length || items.length > 60) return noStoreJson(res, 400, { ok: false, code: 'invalid', error: '操作格式不正確。' });
      for (const item of items) {
        if (!findClass(item?.key)) return noStoreJson(res, 400, { ok: false, code: 'invalid', error: '找不到這個班級，請重新整理。' });
        if (!(Number.isInteger(item.seats) && item.seats >= 0 && item.seats <= 99) || !Number.isInteger(item.version) || item.version < 0) {
          return noStoreJson(res, 400, { ok: false, code: 'invalid', error: '名額須為 0–99 的整數。' });
        }
      }
      let stale = 0;
      for (const { key, seats, version } of items) {
        const target = findClass(key);
        const result = await rpc('class_seats_save', {
          p_scope: scope, p_key: key, p_label: labelOf(target),
          p_seats: seats, p_default: target.seats ?? globalThis.LUBY_DEFAULT_SEATS, p_version: version
        });
        if (result.status !== 'ok') stale += 1;
      }
      if (stale) return noStoreJson(res, 409, { ok: false, code: 'conflict', error: '名額剛有變動（新報名或另一台裝置），已載入最新名額，請確認後再調整。' });
      return await list();
    } catch (error) {
      if (error?.status) return noStoreJson(res, error.status, { ok: false, code: error.code, error: error.message });
      console.error('class seats handler failed', error?.name);
      return noStoreJson(res, 500, { ok: false, code: 'server', error: '系統發生錯誤，請重新整理確認後再試。' });
    }
  };
}
