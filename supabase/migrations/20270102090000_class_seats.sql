-- 班級名額：只新增 class_seat* 物件，不更動既有資料表。
-- seats 為剩餘名額：null＝不限，0＝額滿。沒有資料列的班級沿用班表預設值。
begin;

create table if not exists public.class_seats (
  scope text not null check (scope in ('production', 'preview')),
  class_key text not null check (char_length(class_key) between 5 and 120),
  label text not null check (char_length(label) <= 120),
  seats integer check (seats between 0 and 99),
  version integer not null default 1,
  updated_at timestamptz not null default now(),
  primary key (scope, class_key)
);

create table if not exists public.class_seat_changes (
  id bigint generated always as identity primary key,
  scope text not null,
  class_key text not null,
  label text not null,
  old_seats integer,
  new_seats integer,
  created_at timestamptz not null default now()
);

alter table public.class_seats enable row level security;
alter table public.class_seat_changes enable row level security;
revoke all on public.class_seats, public.class_seat_changes from public, anon, authenticated, service_role;

create or replace function public.class_seats_list(p_scope text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_object_agg(class_key, jsonb_build_object('seats', seats, 'version', version)), '{}')
  from public.class_seats where scope = p_scope
$$;

-- p_version 為畫面看到的版本（尚未儲存過為 0）；不相符代表其他裝置已修改，不覆蓋
create or replace function public.class_seats_save(
  p_scope text, p_key text, p_label text, p_seats integer, p_default integer, p_version integer
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_old integer;
  v_version integer;
begin
  if p_version = 0 then
    insert into public.class_seats(scope, class_key, label, seats) values (p_scope, p_key, p_label, p_seats)
      on conflict do nothing returning version into v_version;
    v_old := p_default;
  else
    select seats into v_old from public.class_seats
      where scope = p_scope and class_key = p_key and version = p_version for update;
    if found then
      update public.class_seats set seats = p_seats, label = p_label, version = version + 1, updated_at = now()
        where scope = p_scope and class_key = p_key returning version into v_version;
    end if;
  end if;
  if v_version is null then return jsonb_build_object('status', 'stale'); end if;
  insert into public.class_seat_changes(scope, class_key, label, old_seats, new_seats)
    values (p_scope, p_key, p_label, v_old, p_seats);
  return jsonb_build_object('status', 'ok');
end $$;

revoke all on function public.class_seats_list(text) from public, anon, authenticated;
revoke all on function public.class_seats_save(text, text, text, integer, integer, integer) from public, anon, authenticated;
grant execute on function public.class_seats_list(text) to service_role;
grant execute on function public.class_seats_save(text, text, text, integer, integer, integer) to service_role;

commit;
notify pgrst, 'reload schema';
