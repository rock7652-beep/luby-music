import '../../assets/class-schedule.js';
import { hasSameOrigin, hasValidAdminSession, noStoreJson } from './admin-session.js';

const currentScope = () => process.env.VERCEL_ENV === 'production' ? 'production' : 'preview';
const findClass = key => globalThis.LUBY_CLASSES.find(c => globalThis.LUBY_CLASS_KEY(c) === key);

// 報名送出前的最後檢查。名額服務中斷時沿用班表預設值，不讓報名整個停擺。
export async function classIsFull(rpc, body, timeout = 3000) {
  const key = globalThis.LUBY_CLASS_KEY({ startDate: body.classStartDate, day: body.classDay, time: body.classTime, teacher: body.classTeacher });
  const fallback = findClass(key)?.seats === 0;
  let timer;
  try {
    const rows = await Promise.race([
      rpc('class_seats_list', { p_scope: currentScope() }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), timeout); })
    ]);
    return rows?.[key] ? rows[key].seats === 0 : fallback;
  } catch {
    console.error('class seats unavailable');
    return fallback;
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
      const target = findClass(body?.key);
      if (!target) return noStoreJson(res, 400, { ok: false, code: 'invalid', error: '找不到這個班級，請重新整理。' });
      const { seats, version } = body;
      if (!(seats === null || Number.isInteger(seats) && seats >= 0 && seats <= 99) || !Number.isInteger(version) || version < 0) {
        return noStoreJson(res, 400, { ok: false, code: 'invalid', error: '名額須為 0–99 的整數。' });
      }
      const result = await rpc('class_seats_save', {
        p_scope: scope, p_key: body.key, p_label: `${target.day} ${target.time} ${target.name}（${target.teacher}）`,
        p_seats: seats, p_default: target.seats ?? null, p_version: version
      });
      if (result.status !== 'ok') return noStoreJson(res, 409, { ok: false, code: 'conflict', error: '另一台裝置剛更新這個班的名額，已載入最新內容，請確認後再調整。' });
      return await list();
    } catch (error) {
      if (error?.status) return noStoreJson(res, error.status, { ok: false, code: error.code, error: error.message });
      console.error('class seats handler failed', error?.name);
      return noStoreJson(res, 500, { ok: false, code: 'server', error: '系統發生錯誤，請重新整理確認後再試。' });
    }
  };
}
