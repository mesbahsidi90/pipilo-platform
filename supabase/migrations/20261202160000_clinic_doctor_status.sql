-- Clinics: «الطبيب وصل / بدا الفحص». Reception sets today's doctor status
-- (away, arrived, started); patients see it on their page and on the
-- take-a-number page, so they know whether to leave home yet.
-- It is for today only: tomorrow it is unknown again. A «نادِ التالي» after the
-- last status change counts as «بدا الفحص».

alter table public.shop_settings
  add column doctor_status text check (doctor_status in ('away', 'arrived', 'started')),
  add column doctor_status_on date,
  add column doctor_status_at timestamptz;
grant select (doctor_status, doctor_status_on, doctor_status_at) on public.shop_settings to authenticated;

-- Today's status: {status, at}, or null when unknown.
create function private.clinic_doctor(branch uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  with s as (
    select case when x.doctor_status_on = private.algiers_today() then x.doctor_status end as status,
           x.doctor_status_at as at
    from public.shop_settings x where x.shop_id = branch
  ), first_call as (
    select min(o.ready_at) as at from public.orders o
    where o.shop_id = branch and o.ready_at >= date_trunc('day', now(), 'Africa/Algiers')
      and o.ready_at >= coalesce((select s.at from s where s.status is not null),
                                 date_trunc('day', now(), 'Africa/Algiers'))
  )
  -- A patient called after the last status change means the doctor is examining.
  select case
    when (select status from s) = 'started' then
      jsonb_build_object('status', 'started', 'at', (select at from s))
    when (select at from first_call) is not null then
      jsonb_build_object('status', 'started', 'at', (select at from first_call))
    when (select status from s) in ('away', 'arrived') then
      jsonb_build_object('status', (select status from s), 'at', (select at from s))
  end;
$$;
revoke all on function private.clinic_doctor(uuid) from public, anon, authenticated;

-- Reception (any team member of the clinic): set today's status; null clears it.
create function public.clinic_doctor_status(state text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare branch uuid := public.current_shop_id();
begin
  if auth.uid() is null or branch is null or not private.is_clinic(branch) then
    raise exception 'Queue access denied' using errcode='42501';
  end if;
  if state is not null and state not in ('away', 'arrived', 'started') then
    raise exception 'Unknown doctor status' using errcode='22023';
  end if;
  insert into public.shop_settings(shop_id, name, doctor_status, doctor_status_on, doctor_status_at)
    select h.id, h.name, state, private.algiers_today(), clock_timestamp()
    from public.shops h where h.id = branch
  on conflict (shop_id) do update set doctor_status = excluded.doctor_status,
    doctor_status_on = excluded.doctor_status_on, doctor_status_at = excluded.doctor_status_at;
  return private.clinic_doctor(branch);
end;
$$;
revoke all on function public.clinic_doctor_status(text) from public, anon;
grant execute on function public.clinic_doctor_status(text) to authenticated;

-- The take-a-number page (anyone with the clinic link).
create function public.clinic_doctor_info(branch uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select private.clinic_doctor(h.id) from public.shops h
  where h.id = branch and h.kind = 'clinic' and h.status = 'active';
$$;
revoke all on function public.clinic_doctor_info(uuid) from public;
grant execute on function public.clinic_doctor_info(uuid) to anon, authenticated;

-- The patient's page: the doctor status rides with the place in line.
create or replace function public.guest_order_extras(ticket uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'coming_at', g.coming_at,
    'google_review_url', case when o.status = 'collected' then coalesce(s.google_review_url, '') else '' end,
    'private_feedback_enabled', o.status = 'collected' and coalesce(s.private_feedback_enabled, false)
      and private.branch_has_feature(o.shop_id, 'feedback'),
    'feedback_sent', exists(select 1 from private.order_feedback f where f.order_id = o.id),
    'rating', (select r.stars from private.order_ratings r where r.order_id = o.id),
    'online', case when o.order_mode is not null then jsonb_build_object(
      'mode', o.order_mode, 'accepted', o.accepted_at is not null, 'details', o.order_details,
      'currency', s.menu_currency) end,
    'room', case when o.status = 'ready' then o.room end,
    'queue', case when o.status = 'preparing' and h.kind = 'clinic' then (
      select jsonb_build_object(
        'ahead', (select count(*) from public.orders x
          where x.shop_id = o.shop_id and x.status = 'preparing'
            and coalesce(x.restored_at, x.created_at) > now() - interval '24 hours'
            and (not x.priority, coalesce(x.restored_at, x.created_at), x.id)
              < (not o.priority, coalesce(o.restored_at, o.created_at), o.id)),
        'priority', o.priority,
        'doctor', private.clinic_doctor(o.shop_id),
        'minutes_each', (
          select case when count(*) >= 3
            then round(extract(epoch from max(c.ready_at) - min(c.ready_at)) / 60 / (count(*) - 1))
          end
          from (select x.ready_at from public.orders x
            where x.shop_id = o.shop_id and x.ready_at > now() - interval '3 hours'
            order by x.ready_at desc limit 10) c)
      )) end
  )
  from public.orders o
  join public.shops h on h.id = o.shop_id
  left join public.order_guest_signals g on g.order_id = o.id
  left join public.shop_settings s on s.shop_id = o.shop_id
  where o.token = ticket and coalesce(o.restored_at, o.created_at) > now() - interval '24 hours'
  limit 1;
$$;

notify pgrst, 'reload schema';
