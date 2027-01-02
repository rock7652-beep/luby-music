-- 線上報名自動扣名額。只新增物件與一個有預設值的欄位。
begin;

alter table public.class_seat_changes add column if not exists source text not null default 'admin'
  check (source in ('admin', 'registration', 'release'));

-- person 是姓名＋電話的不可逆雜湊，只用來避免同一人重複送出時重複扣名額
create table if not exists public.class_seat_holds (
  scope text not null,
  class_key text not null,
  person text not null check (person ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  primary key (scope, class_key, person)
);
alter table public.class_seat_holds enable row level security;
revoke all on public.class_seat_holds from public, anon, authenticated, service_role;

-- status：ok 已扣 1／repeat 三天內同一人重送，不再扣／unlimited 不限／full 額滿
create or replace function public.class_seats_reserve(
  p_scope text, p_key text, p_label text, p_default integer, p_person text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_seats integer;
begin
  if p_default is not null then
    insert into public.class_seats(scope, class_key, label, seats) values (p_scope, p_key, p_label, p_default)
      on conflict do nothing;
  end if;
  -- 鎖住該班，同時報名會逐一處理
  select seats into v_seats from public.class_seats where scope = p_scope and class_key = p_key for update;
  if v_seats is null then return jsonb_build_object('status', 'unlimited', 'seats', null); end if;
  if exists (select 1 from public.class_seat_holds where scope = p_scope and class_key = p_key
             and person = p_person and created_at > now() - interval '3 days') then
    return jsonb_build_object('status', 'repeat', 'seats', v_seats);
  end if;
  if v_seats = 0 then return jsonb_build_object('status', 'full', 'seats', 0); end if;
  update public.class_seats set seats = v_seats - 1, version = version + 1, updated_at = now()
    where scope = p_scope and class_key = p_key;
  insert into public.class_seat_holds(scope, class_key, person) values (p_scope, p_key, p_person)
    on conflict (scope, class_key, person) do update set created_at = now();
  insert into public.class_seat_changes(scope, class_key, label, old_seats, new_seats, source)
    values (p_scope, p_key, p_label, v_seats, v_seats - 1, 'registration');
  return jsonb_build_object('status', 'ok', 'seats', v_seats - 1);
end $$;

-- 報名確定被拒絕時還回名額；沒有保留紀錄就不動作，重複呼叫也只還一次
create or replace function public.class_seats_release(p_scope text, p_key text, p_label text, p_person text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_seats integer;
begin
  select seats into v_seats from public.class_seats where scope = p_scope and class_key = p_key for update;
  delete from public.class_seat_holds where scope = p_scope and class_key = p_key and person = p_person;
  if not found or v_seats is null or v_seats >= 99 then return jsonb_build_object('status', 'none'); end if;
  update public.class_seats set seats = v_seats + 1, version = version + 1, updated_at = now()
    where scope = p_scope and class_key = p_key;
  insert into public.class_seat_changes(scope, class_key, label, old_seats, new_seats, source)
    values (p_scope, p_key, p_label, v_seats, v_seats + 1, 'release');
  return jsonb_build_object('status', 'ok', 'seats', v_seats + 1);
end $$;

revoke all on function public.class_seats_reserve(text, text, text, integer, text) from public, anon, authenticated;
revoke all on function public.class_seats_release(text, text, text, text) from public, anon, authenticated;
grant execute on function public.class_seats_reserve(text, text, text, integer, text) to service_role;
grant execute on function public.class_seats_release(text, text, text, text) to service_role;

commit;
notify pgrst, 'reload schema';
