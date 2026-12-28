import { hasSameOrigin, hasValidAdminSession, noStoreJson } from './admin-session.js';
import { ACTIONS, ExpenseError, planImport, publicState, sha256, verifyImport } from './expense-core.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_ATTEMPTS = 8;

// rpc 由外部傳入，測試可接上隔離的 PostgreSQL
export function createExpenseHandler(rpc) {
  // 只有正式部署能碰正式帳務；其餘環境一律使用 Preview 帳本
  const currentScope = () => process.env.VERCEL_ENV === 'production' ? 'production' : 'preview';
  const load = (scope, requestId = null) => rpc('expense_snapshot', { p_scope: scope, p_request_id: requestId });
  const envelope = (scope, snapshot) => ({ ok: true, preview: scope === 'preview', revision: snapshot.revision, state: publicState(snapshot) });

  async function mutate(scope, body) {
    const { requestId, ...payload } = body;
    const run = Object.hasOwn(ACTIONS, body.action) ? ACTIONS[body.action] : null;
    if (!run || !UUID.test(String(requestId || ''))) throw new ExpenseError(400, 'invalid', '操作格式不正確。');
    const hash = sha256(payload);
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      const snapshot = await load(scope, requestId);
      if (snapshot.operation) {
        if (snapshot.operation.hash !== hash) throw new ExpenseError(409, 'conflict', '操作編號重複，請重新整理後再試。');
        return { ...envelope(scope, snapshot), replayed: true, ...importResult(body, snapshot) };
      }
      const plan = run(snapshot, body, { scope, requestId, now: new Date() });
      if (!plan.changes) return { ...envelope(scope, snapshot), ...importResult(body, snapshot, plan.report) };
      const result = await rpc('expense_commit', {
        p_scope: scope, p_expected_revision: snapshot.revision, p_request_id: requestId, p_request_hash: hash,
        p_action: body.action, p_detail: plan.detail || {}, p_changes: plan.changes
      });
      if (result.status === 'ok') {
        const saved = await load(scope);
        return { ...envelope(scope, saved), ...importResult(body, saved, plan.report) };
      }
      if (result.status === 'mismatch') throw new ExpenseError(409, 'conflict', '操作編號重複，請重新整理後再試。');
      // stale：其他裝置剛寫入，重新讀取並重新檢查；replayed：下一輪會讀到已完成的操作
      await new Promise(resolve => setTimeout(resolve, 20 + Math.random() * 60 * (attempt + 1)));
    }
    throw new ExpenseError(409, 'busy', '其他裝置正在更新，這次尚未儲存，請再試一次。');
  }
  function importResult(body, snapshot, report) {
    if (body.action !== 'import') return {};
    const plan = planImport(snapshot, body.source, body.duplicates);
    return { report: report || plan.report, verification: verifyImport(snapshot, plan.source) };
  }

  return async function handler(req, res) {
    try {
      if (!hasValidAdminSession(req)) return noStoreJson(res, 401, { ok: false, code: 'login', error: '請先登入管理後台' });
      const scope = currentScope();
      if (req.method === 'GET') {
        if (req.query?.since !== undefined) {
          const revision = await rpc('expense_revision', { p_scope: scope });
          if (String(revision) === String(req.query.since)) return noStoreJson(res, 200, { ok: true, unchanged: true, revision });
        }
        return noStoreJson(res, 200, envelope(scope, await load(scope)));
      }
      if (req.method !== 'POST') {
        res.setHeader('Allow', 'GET, POST');
        return noStoreJson(res, 405, { ok: false, error: 'Method not allowed' });
      }
      if (!hasSameOrigin(req)) return noStoreJson(res, 403, { ok: false, code: 'forbidden', error: '來源驗證失敗' });
      let body;
      try { body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body; } catch { body = null; }
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ExpenseError(400, 'invalid', '操作格式不正確。');

      if (body.action === 'checkImport') {
        const { report } = planImport(await load(scope), body.source, body.duplicates);
        return noStoreJson(res, 200, { ok: true, report });
      }
      if (body.action === 'resetPreview') {
        if (scope !== 'preview') throw new ExpenseError(403, 'forbidden', '正式帳務不可清空。');
        await rpc('expense_reset_preview', {});
        return noStoreJson(res, 200, envelope(scope, await load(scope)));
      }
      return noStoreJson(res, 200, await mutate(scope, body));
    } catch (error) {
      if (error instanceof ExpenseError) return noStoreJson(res, error.status, { ok: false, code: error.code, error: error.message });
      console.error('expense handler failed', error?.name);
      return noStoreJson(res, 500, { ok: false, code: 'server', error: '系統發生錯誤，請重新整理確認後再試。' });
    }
  };
}
