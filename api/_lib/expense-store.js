import { ExpenseError } from './expense-core.js';

// 公司支出只允許使用陸比音樂自己的專案；環境變數若指向其他專案一律拒絕。
const PROJECT_ORIGIN = 'https://afsowcntqlimbtyfnceu.supabase.co';
const notReady = message => new ExpenseError(503, 'not_ready', message);

export async function supabaseRpc(name, params) {
  if (process.env.SUPABASE_URL && process.env.SUPABASE_URL.replace(/\/+$/, '') !== PROJECT_ORIGIN) {
    throw notReady('資料庫設定不是陸比音樂的 Supabase 專案，已停止存取。');
  }
  const key = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  if (!key) throw notReady('雲端資料庫金鑰尚未設定。');
  const headers = { apikey: key, 'Content-Type': 'application/json' };
  if (key.startsWith('eyJ')) headers.Authorization = 'Bearer ' + key;
  let response, data = null;
  try {
    response = await fetch(PROJECT_ORIGIN + '/rest/v1/rpc/' + name, {
      method: 'POST', headers, body: JSON.stringify(params), signal: AbortSignal.timeout(20000)
    });
    const body = await response.text();
    data = body ? JSON.parse(body) : null;
  } catch {
    throw new ExpenseError(503, 'unavailable', '暫時無法連線到雲端資料庫，請稍後再試。');
  }
  if (response.ok) return data;
  if (data?.code === 'PGRST202') throw notReady('雲端支出資料表尚未建立。');
  if (data?.code === '23505') throw new ExpenseError(409, 'conflict', '資料已在另一台裝置變更，請重新整理後再試。');
  // 資料庫訊息可能包含帳務內容，只留代碼供查詢
  console.error('expense rpc failed', name, response.status, data?.code || '');
  throw new ExpenseError(502, 'database', '雲端資料庫拒絕了這次操作，資料未變更。');
}
