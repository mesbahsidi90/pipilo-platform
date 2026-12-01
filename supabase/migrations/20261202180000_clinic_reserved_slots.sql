-- Clinics: reserved places in the line («أماكن محجوزة في الطابور»).
-- The clinic picks which numbers of its own line are kept for home bookings
-- (for example 3, 6, 9, 12, 15). A clinic that still hands out paper numbers
-- skips those numbers on paper, so nobody gets the same number twice.
--   * a home booking takes the lowest free reserved number that the line has
--     not passed yet; the home quota is the count of reserved numbers;
--   * numbers handed out in Bipilo (QR at reception, «أضف رقم دور») skip them;
--   * with reserved numbers the line goes by number, not by arrival time;
--   * «قدّامك» for a clinic that keeps paper: the places between the last
--     number called in Bipilo and the patient's number, minus reserved
--     numbers nobody booked.
-- Without reserved numbers nothing changes.

-- Up to 30 distinct numbers from 1 to 500.
create function private.valid_slots(slots smallint[]) returns boolean
language sql immutable set search_path = '' as $$
  select cardinality(slots) <= 30
    and coalesce((select bool_and(s between 1 and 500) from unnest(slots) s), true)
    and cardinality(slots) = (select count(distinct s) from unnest(slots) s);
$$;

alter table public.shop_settings
  add column reserved_slots smallint[] not null default '{}' check (private.valid_slots(reserved_slots));
grant select (reserved_slots) on public.shop_settings to authenticated;
grant insert (reserved_slots), update (reserved_slots) on public.shop_settings to authenticated;

-- The branch's reserved numbers ('{}' when none).
create function private.clinic_slots(branch uuid) returns smallint[]
language sql stable security definer set search_path = '' as $$
  select coalesce((select s.reserved_slots from public.shop_settings s where s.shop_id = branch), '{}');
$$;
revoke all on function private.clinic_slots(uuid) from public, anon, authenticated;

-- Reserved numbers still free today: not taken (a patient who cancelled
-- frees theirs) and not passed (no higher number called today).
create function private.clinic_free_slots(branch uuid) returns integer[]
language sql stable security definer set search_path = '' as $$
  with day as (select date_trunc('day', now(), 'Africa/Algiers') as start),
  passed as (
    select coalesce(max(o.number::integer), 0) as n from public.orders o, day
    where o.shop_id = branch and o.ready_at >= day.start
  )
  select coalesce(array_agg(s::integer order by s), '{}')
  from unnest(private.clinic_slots(branch)) s, day, passed
  where s > passed.n
    and not exists (select 1 from public.orders o where o.shop_id = branch and o.number = s::text
      and o.created_at >= day.start and (o.status <> 'cancelled' or o.guest_cancelled_at is null));
$$;
revoke all on function private.clinic_free_slots(uuid) from public, anon, authenticated;

-- How many patients are before this one.
create function private.clinic_ahead(ticket_id uuid) returns integer
language plpgsql stable security definer set search_path = '' as $$
declare
  o public.orders%rowtype;
  slots smallint[];
  mine integer;
  last_called integer;
  day_start timestamptz := date_trunc('day', now(), 'Africa/Algiers');
begin
  select * into o from public.orders where id = ticket_id;
  if not found then return null; end if;
  slots := private.clinic_slots(o.shop_id);
  if cardinality(slots) = 0 then
    return (select count(*) from public.orders x
      where x.shop_id = o.shop_id and x.status = 'preparing'
        and coalesce(x.restored_at, x.created_at) > now() - interval '24 hours'
        and (not x.priority, coalesce(x.restored_at, x.created_at), x.id)
          < (not o.priority, coalesce(o.restored_at, o.created_at), o.id));
  end if;
  mine := o.number::integer;
  -- The whole line is in Bipilo: count who waits before, by number.
  if exists (select 1 from public.orders x where x.shop_id = o.shop_id and not x.remote
             and x.created_at >= day_start) then
    return (select count(*) from public.orders x
      where x.shop_id = o.shop_id and x.status = 'preparing'
        and coalesce(x.restored_at, x.created_at) > now() - interval '24 hours'
        and (not x.priority, x.number::integer, x.id) < (not o.priority, mine, o.id));
  end if;
  -- Paper line: only home bookings are in Bipilo.
  select coalesce(max(x.number::integer), 0) into last_called from public.orders x
  where x.shop_id = o.shop_id and x.ready_at >= day_start and x.number::integer < mine;
  return greatest(0, mine - 1 - last_called - (
    select count(*) from unnest(slots) s
    where s > last_called and s < mine
      and not exists (select 1 from public.orders x where x.shop_id = o.shop_id and x.number = s::text
        and x.created_at >= day_start and x.status in ('preparing', 'ready', 'collected'))));
end;
$$;
revoke all on function private.clinic_ahead(uuid) from public, anon, authenticated;

-- «قرب دورك» uses the same count.
create or replace function private.clinic_near_alerts(branch uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare secret text; patient uuid;
begin
  select webhook_secret into secret from private.bippo_push_config where id=true;
  for patient in
    select o.id from public.orders o
    where o.shop_id=branch and o.status='preparing' and o.near_alerted_at is null
      and coalesce(o.restored_at,o.created_at)>now()-interval '24 hours'
      and exists(select 1 from public.push_subscriptions p where p.order_id=o.id)
      and private.clinic_ahead(o.id) <= 2
  loop
    update public.orders set near_alerted_at=clock_timestamp() where id=patient;
    if secret is not null then
      perform net.http_post(
        url:='https://kdvtqlqiervznhzbpjcx.supabase.co/functions/v1/order-alerts/near',
        headers:=jsonb_build_object('Content-Type','application/json','x-bippo-webhook',secret),
        body:=jsonb_build_object('order_id',patient),
        timeout_milliseconds:=10000);
    end if;
  end loop;
end;
$$;

create or replace function clinic_queue_private.run(operation text, branch uuid, request_token uuid,
  call_room text default null, here uuid default null, phone text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  target uuid;
  venue text;
  paused boolean;
  rooms text[];
  quota integer;
  opens integer;
  secret uuid;
  slots smallint[];
  free_slots integer[];
  on_site boolean;
  used integer;
  available integer;
  is_open boolean;
  clean_phone text;
  remote_booking boolean;
  result public.orders%rowtype;
  next_number integer;
  day_start timestamptz := date_trunc('day', now(), 'Africa/Algiers');
begin
  if operation in ('info','join') then
    target := branch;
  elsif operation in ('add','next') and auth.uid() is not null then
    target := public.current_shop_id();
  else
    raise exception 'Queue access denied' using errcode='42501';
  end if;

  select coalesce(s.name, h.name), coalesce(s.queue_paused_on = private.algiers_today(), false),
         coalesce(s.clinic_rooms, '{}'), coalesce(s.remote_quota, 0), coalesce(s.remote_opens_hour, 7),
         s.reception_key, coalesce(s.reserved_slots, '{}')
    into venue, paused, rooms, quota, opens, secret, slots
  from public.shops h left join public.shop_settings s on s.shop_id=h.id
  where h.id=target and h.kind='clinic' and h.status='active';
  if not found then return null; end if;
  -- With reserved numbers, the home quota is how many there are.
  if cardinality(slots) > 0 then quota := cardinality(slots); end if;

  on_site := quota = 0 or (here is not null and here = secret);
  is_open := extract(hour from now() at time zone 'Africa/Algiers') >= opens;
  if not on_site then
    if cardinality(slots) > 0 then
      available := cardinality(private.clinic_free_slots(target));
    else
      select count(*) into used from public.orders
      where shop_id=target and remote and created_at>=day_start
        and (status <> 'cancelled' or guest_cancelled_at is null);
      available := greatest(quota - used, 0);
    end if;
  end if;

  if operation='info' then
    return jsonb_build_object('name', venue, 'paused', paused)
      || case when on_site then '{}'::jsonb else jsonb_build_object('remote', jsonb_build_object(
           'quota', quota, 'left', available, 'opens', opens, 'open', is_open)) end;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(target::text, 673));
  if operation='next' then
    if call_room is not null and not (call_room = any(rooms)) then
      raise exception 'Unknown room' using errcode='22023';
    end if;
    select * into result from public.orders
    where shop_id=target and status='preparing'
      and coalesce(restored_at,created_at)>now()-interval '24 hours'
    order by priority desc,
      case when cardinality(slots) > 0 then number::integer end,
      coalesce(restored_at,created_at), id
    limit 1 for update skip locked;
    if not found then return null; end if;
    update public.orders set status='ready', room=call_room where id=result.id returning * into result;
  else
    remote_booking := operation='join' and not on_site;
    if operation='join' then
      if request_token is null then raise exception 'Missing request token' using errcode='22023'; end if;
      select * into result from public.orders
      where clinic_request_key=request_token and shop_id=target and created_at>now()-interval '24 hours';
      if found then return jsonb_build_object('number',result.number,'token',result.token); end if;
      if paused then return jsonb_build_object('paused', true); end if;
      if remote_booking then
        clean_phone := regexp_replace(coalesce(phone, ''), '[\s().-]', '', 'g');
        if clean_phone !~ '^\+?[0-9]{6,15}$' then return jsonb_build_object('error', 'phone'); end if;
        if not is_open then return jsonb_build_object('error', 'not_open', 'opens', opens); end if;
        if exists (select 1 from public.orders where shop_id=target and remote and guest_phone=clean_phone
                   and created_at>=day_start and status in ('preparing','ready')) then
          return jsonb_build_object('error', 'phone_used');
        end if;
        -- Count again under the lock, so two last-second bookings cannot both pass.
        if cardinality(slots) > 0 then
          free_slots := private.clinic_free_slots(target);
          if cardinality(free_slots) = 0 then return jsonb_build_object('error', 'full'); end if;
        else
          select count(*) into used from public.orders
          where shop_id=target and remote and created_at>=day_start
            and (status <> 'cancelled' or guest_cancelled_at is null);
          if used >= quota then return jsonb_build_object('error', 'full'); end if;
        end if;
      end if;
      if (select count(*) from public.orders where shop_id=target and created_at>now()-interval '1 minute') >= 20
        or (select count(*) from public.orders where shop_id=target and created_at>=day_start) >= 500 then
        return null;
      end if;
    end if;
    if (select count(*) from public.orders where shop_id=target and status in ('preparing','ready') and coalesce(restored_at,created_at)>=day_start) >= 100 then
      return null;
    end if;
    if remote_booking and cardinality(slots) > 0 then
      -- A home booking takes the first free reserved number.
      next_number := free_slots[1];
    else
      -- Numbers handed out here follow the clinic's own line: after the last
      -- one given today, skipping the reserved numbers.
      select coalesce(max(number::integer),0) into next_number
      from public.orders where shop_id=target and created_at>=day_start
        and not (remote and cardinality(slots) > 0);
      select n into next_number
      from generate_series(1,9999) n
      where not exists (
        select 1 from public.orders o where o.shop_id=target and o.number=n::text
        and (o.status in ('preparing','ready') or o.created_at>=day_start)
      ) and not (n = any(slots))
      order by case when n>next_number then 0 else 1 end,n limit 1;
    end if;
    if next_number is null then return null; end if;
    insert into public.orders(shop_id,number,clinic_request_key,remote,guest_phone)
      values(target,next_number::text,case when operation='join' then request_token end,
        remote_booking, case when remote_booking then clean_phone end)
      returning * into result;
  end if;
  if operation='join' then return jsonb_build_object('number',result.number,'token',result.token); end if;
  return jsonb_build_object('id',result.id,'number',result.number,'token',result.token,
    'status',result.status,'created_at',result.created_at,'tracking_code',result.tracking_code,
    'priority',result.priority,'room',result.room);
end;
$$;

-- The patient's page: «قدّامك» from the same count.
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
        'ahead', private.clinic_ahead(o.id),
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
