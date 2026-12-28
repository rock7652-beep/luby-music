-- 陸比音樂｜公司支出雲端帳本
-- 只能套用於 Supabase 專案 afsowcntqlimbtyfnceu（luby-music）。
-- 只新增 expense_* 物件，不修改或刪除任何既有資料表；可重複執行。
--
-- scope 將正式帳務與 Preview 測試資料分開，由伺服器依 VERCEL_ENV 決定，瀏覽器不能指定。
-- 所有寫入都必須經過 expense_commit：先鎖住帳本、比對 revision，再一次寫入。
begin;

create table if not exists public.expense_ledgers (
  scope text primary key check (scope in ('production', 'preview')),
  revision bigint not null default 0,
  -- 固定支出、期初月份總額與舊系統內建明細：{fixed, baseMonthTotals, augustBase}
  seed jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists public.expense_entries (
  scope text not null references public.expense_ledgers(scope),
  ref text not null check (ref like 'custom:%'),
  data jsonb not null,
  -- 匯入當下的原始資料，永不改寫，用於核對與防止重複匯入
  legacy_raw jsonb,
  entry_date text not null generated always as (data->>'date') stored
    check (entry_date ~ '^\d{4}-\d{2}-\d{2}$'),
  item text not null generated always as (data->>'item') stored check (btrim(item) <> ''),
  amount bigint not null generated always as ((data->>'amount')::bigint) stored check (amount > 0),
  payment text not null generated always as (data->>'payment') stored
    check (payment in ('公司轉帳', '個人代墊')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- 刪除只做標記：保留內容可供復原，也避免舊裝置重新匯入時復活
  deleted_at timestamptz,
  primary key (scope, ref)
);

create table if not exists public.expense_reviews (
  scope text not null references public.expense_ledgers(scope),
  ref text not null,
  data jsonb not null,
  legacy_raw jsonb,
  primary key (scope, ref)
);

create table if not exists public.expense_batches (
  scope text not null references public.expense_ledgers(scope),
  id text not null,
  data jsonb not null,
  legacy_raw jsonb,
  total bigint not null generated always as ((data->>'total')::bigint) stored check (total > 0),
  created_at timestamptz not null default now(),
  primary key (scope, id)
);

create table if not exists public.expense_batch_items (
  scope text not null,
  batch_id text not null,
  ref text not null,
  amount bigint not null check (amount > 0),
  active boolean not null,
  primary key (scope, batch_id, ref),
  foreign key (scope, batch_id) references public.expense_batches(scope, id)
);
-- 同一筆支出最多只能存在於一個有效的報銷批次
create unique index if not exists expense_batch_items_one_active
  on public.expense_batch_items (scope, ref) where active;

-- 每次匯入都保存來源的完整內容
create table if not exists public.expense_imports (
  scope text not null references public.expense_ledgers(scope),
  id uuid not null,
  sha256 text not null,
  device text not null default '',
  payload jsonb not null,
  report jsonb not null,
  created_at timestamptz not null default now(),
  primary key (scope, id)
);

-- 操作紀錄；request_id 讓斷線重送不會重複記帳
create table if not exists public.expense_operations (
  scope text not null references public.expense_ledgers(scope),
  request_id uuid not null,
  request_hash text not null,
  action text not null,
  detail jsonb not null default '{}'::jsonb,
  revision bigint not null,
  created_at timestamptz not null default now(),
  primary key (scope, request_id)
);

do $$
declare t text;
begin
  foreach t in array array['expense_ledgers','expense_entries','expense_reviews','expense_batches',
                           'expense_batch_items','expense_imports','expense_operations'] loop
    execute format('alter table public.%I enable row level security', t);
    -- 不建立任何 policy，並收回直接存取權；連伺服器金鑰也只能透過下方函式讀寫
    execute format('revoke all on table public.%I from public, anon, authenticated, service_role', t);
  end loop;
end $$;

create or replace function public.expense_snapshot(p_scope text, p_request_id uuid default null)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'revision', coalesce((select revision from public.expense_ledgers where scope = p_scope), 0),
    'seed', (select seed from public.expense_ledgers where scope = p_scope),
    'entries', coalesce((select jsonb_agg(jsonb_build_object('ref', ref, 'data', data, 'legacyRaw', legacy_raw,
        'deletedAt', deleted_at) order by created_at, ref) from public.expense_entries where scope = p_scope), '[]'),
    'reviews', coalesce((select jsonb_agg(jsonb_build_object('ref', ref, 'data', data, 'legacyRaw', legacy_raw)
        order by ref) from public.expense_reviews where scope = p_scope), '[]'),
    'batches', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'data', data, 'legacyRaw', legacy_raw)
        order by created_at, id) from public.expense_batches where scope = p_scope), '[]'),
    'skippedRefs', coalesce((select jsonb_agg(distinct s.value) from public.expense_imports i,
        lateral jsonb_array_elements(coalesce(i.report->'skippedRefs', '[]')) s where i.scope = p_scope), '[]'),
    'operation', (select jsonb_build_object('hash', request_hash, 'detail', detail) from public.expense_operations
        where scope = p_scope and request_id = p_request_id)
  )
$$;

create or replace function public.expense_revision(p_scope text)
returns bigint language sql stable security definer set search_path = '' as $$
  select coalesce((select revision from public.expense_ledgers where scope = p_scope), 0)
$$;

create or replace function public.expense_commit(
  p_scope text, p_expected_revision bigint, p_request_id uuid, p_request_hash text,
  p_action text, p_detail jsonb, p_changes jsonb
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_revision bigint;
  v_hash text;
  c jsonb;
begin
  insert into public.expense_ledgers(scope) values (p_scope) on conflict do nothing;
  select revision into v_revision from public.expense_ledgers where scope = p_scope for update;

  select request_hash into v_hash from public.expense_operations
    where scope = p_scope and request_id = p_request_id;
  if found then
    return jsonb_build_object('status', case when v_hash = p_request_hash then 'replayed' else 'mismatch' end);
  end if;
  if v_revision is distinct from p_expected_revision then
    return jsonb_build_object('status', 'stale');
  end if;

  if jsonb_typeof(p_changes->'seed') = 'object' then
    update public.expense_ledgers set seed = p_changes->'seed' where scope = p_scope and seed is null;
    if not found then raise exception 'expense seed already exists'; end if;
  end if;

  -- 新增一律用單純 insert；重複鍵會讓整筆交易復原，不會覆蓋
  for c in select value from jsonb_array_elements(coalesce(p_changes->'insertEntries', '[]')) loop
    insert into public.expense_entries(scope, ref, data, legacy_raw)
      values (p_scope, c->>'ref', c->'data', c->'legacyRaw');
  end loop;
  for c in select value from jsonb_array_elements(coalesce(p_changes->'updateEntries', '[]')) loop
    update public.expense_entries set data = c->'data', updated_at = now()
      where scope = p_scope and ref = c->>'ref' and deleted_at is null;
    if not found then raise exception 'expense entry missing'; end if;
  end loop;
  for c in select value from jsonb_array_elements(coalesce(p_changes->'deleteEntries', '[]')) loop
    if exists (select 1 from public.expense_batch_items
               where scope = p_scope and ref = c #>> '{}' and active) then
      raise exception 'expense entry is reimbursed';
    end if;
    update public.expense_entries set deleted_at = now(), updated_at = now()
      where scope = p_scope and ref = c #>> '{}' and deleted_at is null;
    if not found then raise exception 'expense entry missing'; end if;
  end loop;

  for c in select value from jsonb_array_elements(coalesce(p_changes->'setReviews', '[]')) loop
    insert into public.expense_reviews(scope, ref, data, legacy_raw)
      values (p_scope, c->>'ref', c->'data', c->'legacyRaw')
      on conflict (scope, ref) do update set data = excluded.data;
  end loop;

  for c in select value from jsonb_array_elements(coalesce(p_changes->'insertBatches', '[]')) loop
    insert into public.expense_batches(scope, id, data, legacy_raw)
      values (p_scope, c #>> '{data,id}', c->'data', c->'legacyRaw');
    insert into public.expense_batch_items(scope, batch_id, ref, amount, active)
      select p_scope, c #>> '{data,id}', i.value->>'ref', (i.value->>'amount')::bigint,
             (c #>> '{data,revokedAt}') is null
      from jsonb_array_elements(c #> '{data,items}') i;
  end loop;
  -- 批次內容不可修改，只能補上撤銷資訊
  for c in select value from jsonb_array_elements(coalesce(p_changes->'revokeBatches', '[]')) loop
    update public.expense_batches
      set data = data || jsonb_build_object('revokedAt', c->>'revokedAt', 'undoReason', c->>'undoReason')
      where scope = p_scope and id = c->>'id' and (data->>'revokedAt') is null;
    if not found then raise exception 'expense batch missing'; end if;
    update public.expense_batch_items set active = false where scope = p_scope and batch_id = c->>'id';
  end loop;

  if jsonb_typeof(p_changes->'import') = 'object' then
    c := p_changes->'import';
    insert into public.expense_imports(scope, id, sha256, device, payload, report)
      values (p_scope, p_request_id, c->>'sha256', coalesce(c->>'device', ''), c->'payload', c->'report');
  end if;

  update public.expense_ledgers set revision = revision + 1, updated_at = now()
    where scope = p_scope returning revision into v_revision;
  insert into public.expense_operations(scope, request_id, request_hash, action, detail, revision)
    values (p_scope, p_request_id, p_request_hash, p_action, coalesce(p_detail, '{}'), v_revision);
  return jsonb_build_object('status', 'ok', 'revision', v_revision);
end $$;

-- 只清除 Preview 測試帳本；scope 寫死，無法用於正式帳務
create or replace function public.expense_reset_preview()
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.expense_ledgers where scope = 'preview' for update;
  delete from public.expense_batch_items where scope = 'preview';
  delete from public.expense_batches where scope = 'preview';
  delete from public.expense_reviews where scope = 'preview';
  delete from public.expense_entries where scope = 'preview';
  delete from public.expense_imports where scope = 'preview';
  delete from public.expense_operations where scope = 'preview';
  update public.expense_ledgers set seed = null, revision = revision + 1, updated_at = now() where scope = 'preview';
end $$;

revoke all on function public.expense_snapshot(text, uuid) from public, anon, authenticated;
revoke all on function public.expense_revision(text) from public, anon, authenticated;
revoke all on function public.expense_commit(text, bigint, uuid, text, text, jsonb, jsonb) from public, anon, authenticated;
revoke all on function public.expense_reset_preview() from public, anon, authenticated;
grant execute on function public.expense_snapshot(text, uuid) to service_role;
grant execute on function public.expense_revision(text) to service_role;
grant execute on function public.expense_commit(text, bigint, uuid, text, text, jsonb, jsonb) to service_role;
grant execute on function public.expense_reset_preview() to service_role;

commit;
notify pgrst, 'reload schema';
