-- 名額清單多回傳 manual：店長是否曾在後台調整過。沒調整過的班可由報名名單帶入剩餘名額。
create or replace function public.class_seats_list(p_scope text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_object_agg(s.class_key, jsonb_build_object('seats', s.seats, 'version', s.version,
    'manual', exists (select 1 from public.class_seat_changes c
      where c.scope = s.scope and c.class_key = s.class_key and c.source = 'admin'))), '{}')
  from public.class_seats s where s.scope = p_scope
$$;
notify pgrst, 'reload schema';
