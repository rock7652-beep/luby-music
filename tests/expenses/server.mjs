// 本機驗收伺服器：靜態檔 + 真正的 API handler + 拋棄式 PostgreSQL
import http from 'node:http';
import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { startDb } from './db.mjs';
import { createExpenseHandler } from '../../api/_lib/expense-handler.js';
import { createClassSeatsHandler } from '../../api/_lib/class-seats.js';
import { createRegisterHandler } from '../../api/register.js';
import adminAuth from '../../api/admin-auth.js';

export const PASSWORD = 'local-test-only';
const ROOT = new URL('../../', import.meta.url).pathname;
const TYPES = { '.txt': 'text/plain', '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg' };

export async function startServer({ port = 0 } = {}) {
  process.env.ADMIN_SESSION_SECRET ||= crypto.randomBytes(32).toString('hex');
  process.env.ADMIN_PASSWORD_HASH = 's:' + crypto.scryptSync(PASSWORD, 's', 32).toString('hex');
  process.env.VERCEL_ENV = 'preview';
  const db = startDb();
  const control = { fail: null, privateData: null };
  const expenses = createExpenseHandler(async (name, params) => {
    if (control.fail) { const f = control.fail; if (f.once) control.fail = null; if (f.after) await db.rpc(name, params); throw f.error; }
    return db.rpc(name, params);
  });
  const classSeats = createClassSeatsHandler((name, params) => { if (control.seatsDown) throw new Error('down'); return db.rpc(name, params); });
  const register = createRegisterHandler((name, params) => db.rpc(name, params));
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const chunks = []; for await (const c of req) chunks.push(c);
    req.query = Object.fromEntries(url.searchParams);
    req.body = chunks.length ? Buffer.concat(chunks).toString() : undefined;
    res.status = s => { res.statusCode = s; return res; };
    res.json = b => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(b)); return res; };
    if (url.pathname === '/api/admin-auth') return adminAuth(req, res);
    if (url.pathname === '/api/expenses') return expenses(req, res);
    if (url.pathname === '/api/class-seats') return classSeats(req, res);
    if (url.pathname === '/api/admin-registrations') { // 模擬 Google 試算表名單
      if (control.peopleDown) return res.status(502).json({ ok: false, error: '暫時無法讀取線上報名資料' });
      if (req.method === 'POST') { const { ids } = JSON.parse(req.body); control.people = control.people.filter(r => !ids.includes(r['資料ID'])); return res.status(200).json({ ok: true, removed: ids.length }); }
      return res.status(200).json({ ok: true, rows: control.people || [] });
    }
    if (url.pathname === '/api/register') return register(req, res);
    if (url.pathname === '/assets/expense-data.private.js' && control.privateData) { res.setHeader('Content-Type', 'text/javascript'); return res.end('window.LUBY_EXPENSE_DATA=' + JSON.stringify(control.privateData)); }
    const file = path.normalize(path.join(ROOT, url.pathname.endsWith('/') ? url.pathname + 'index.html' : url.pathname));
    try { if (!file.startsWith(ROOT)) throw 0; const data = await readFile(file); res.setHeader('Content-Type', (TYPES[path.extname(file)] || 'application/octet-stream') + '; charset=utf-8'); res.end(data); }
    catch { res.statusCode = 404; res.end('not found'); }
  });
  await new Promise(r => server.listen(port, '127.0.0.1', r));
  return { url: 'http://localhost:' + server.address().port, db, control, stop() { server.closeAllConnections(); server.close(); db.stop(); } };
}
