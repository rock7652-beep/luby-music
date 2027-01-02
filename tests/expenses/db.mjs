// 拋棄式本機 PostgreSQL。只接受自行建立的 socket，不讀任何外部連線設定。
import { execFileSync, execFile } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const BIN = process.env.PG_BIN || ['/usr/lib/postgresql/16/bin', '/usr/lib/postgresql/17/bin'].find(existsSync);
const MIGRATIONS = ['20261228090000_company_expenses.sql', '20270102090000_class_seats.sql', '20270102120000_class_seat_reserve.sql', '20270102150000_class_seats_manual.sql']
  .map(name => new URL('../../supabase/migrations/' + name, import.meta.url).pathname);

export function startDb() {
  const dir = mkdtempSync(path.join(tmpdir(), 'luby-expense-pg-'));
  chmodSync(dir, 0o777);
  const asPg = (cmd, args) => process.getuid() === 0
    ? execFileSync('runuser', ['-u', 'postgres', '--', path.join(BIN, cmd), ...args], { stdio: 'pipe', cwd: '/' })
    : execFileSync(path.join(BIN, cmd), args, { stdio: 'pipe', cwd: '/' });
  const data = path.join(dir, 'data');
  asPg('initdb', ['-D', data, '-U', 'postgres', '-A', 'trust', '-E', 'UTF8']);
  asPg('pg_ctl', ['-D', data, '-w', '-l', path.join(dir, 'log'), '-o', `-k ${dir} -c listen_addresses=''`, 'start']);
  const env = { PATH: process.env.PATH, PGHOST: dir, PGUSER: 'postgres', PGDATABASE: 'postgres' };
  const args = ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=verbose'];
  const sql = (query, role) => execFileSync('psql', args, { env, encoding: 'utf8', input: (role ? `set role ${role};\n` : '') + query, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
  // 模擬 Supabase：服務角色可略過 RLS，且新資料表預設授權給三個 API 角色
  sql(`create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    grant usage on schema public to anon, authenticated, service_role;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant all on functions to anon, authenticated, service_role;`);
  const migrate = () => execFileSync('psql', [...args, ...MIGRATIONS.flatMap(file => ['-f', file])], { env, stdio: 'pipe' });
  migrate();
  const lit = v => v === null ? 'null' : typeof v === 'number' ? String(v) : `'${(typeof v === 'object' ? JSON.stringify(v) : String(v)).replaceAll("'", "''")}'`;
  const rpc = (name, params) => new Promise((resolve, reject) => {
    const query = `set role service_role;\nselect to_jsonb(public.${name}(${Object.entries(params).map(([k, v]) => `${k} => ${lit(v)}`).join(', ')}));`;
    const child = execFile('psql', args, { env, maxBuffer: 1 << 28 }, (err, stdout, stderr) => err
      ? reject(Object.assign(new Error(stderr), { sqlstate: /ERROR:\s+(\w{5}):/.exec(stderr)?.[1] })) : resolve(stdout.trim() ? JSON.parse(stdout) : null));
    child.stdin.end(query);
  });
  const stop = () => { try { asPg('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']); } finally { rmSync(dir, { recursive: true, force: true }); } };
  return { sql, rpc, migrate, stop };
}
