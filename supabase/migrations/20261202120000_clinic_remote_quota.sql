-- Clinics: booking from home with a daily quota.
--   The clinic chooses how many numbers can be taken from home each day
--   (remote_quota, 0 = off) and from what hour (remote_opens_hour, Algiers).
--   The printed reception QR carries a secret (reception_key): a scan of it is
--   "on site" and never counts against the quota. The plain clinic link
--   (shared on Facebook / WhatsApp) is "from home": it needs a phone number,
--   one open number per phone per day, and stops when the quota is used.
--   With remote_quota = 0 everything works as before, old posters included.

alter table public.shop_settings
  add column remote_quota smallint not null default 0 check (remote_quota between 0 and 200),
  add column remote_opens_hour smallint not null default 7 check (remote_opens_hour between 0 and 23),
  add column reception_key uuid not null default gen_random_uuid();
grant select (remote_quota, remote_opens_hour, reception_key) on public.shop_settings to authenticated;
grant insert (remote_quota, remote_opens_hour), update (remote_quota, remote_opens_hour)
  on public.shop_settings to authenticated;

alter table public.orders add column remote boolean not null default false;
-- The board reads orders with select *, so every new column must be readable.
grant select (remote) on public.orders to authenticated;

drop function public.clinic_queue(text, uuid, uuid, text);
drop function clinic_queue_private.run(text, uuid, uuid, text);

create function clinic_queue_private.run(operation text, branch uuid, request_token uuid,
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
  on_site boolean;
  used integer;
  is_open boolean;
  clean_phone text;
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
         s.reception_key
    into venue, paused, rooms, quota, opens, secret
  from public.shops h left join public.shop_settings s on s.shop_id=h.id
  where h.id=target and h.kind='clinic' and h.status='active';
  if not found then return null; end if;

  on_site := quota = 0 or (here is not null and here = secret);
  is_open := extract(hour from now() at time zone 'Africa/Algiers') >= opens;
  if not on_site then
    select count(*) into used from public.orders
    where shop_id=target and remote and created_at>=day_start;
  end if;

  if operation='info' then
    return jsonb_build_object('name', venue, 'paused', paused)
      || case when on_site then '{}'::jsonb else jsonb_build_object('remote', jsonb_build_object(
           'quota', quota, 'left', greatest(quota - used, 0), 'opens', opens, 'open', is_open)) end;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(target::text, 673));
  if operation='next' then
    if call_room is not null and not (call_room = any(rooms)) then
      raise exception 'Unknown room' using errcode='22023';
    end if;
    select * into result from public.orders
    where shop_id=target and status='preparing'
      and coalesce(restored_at,created_at)>now()-interval '24 hours'
    order by priority desc, coalesce(restored_at,created_at), id
    limit 1 for update skip locked;
    if not found then return null; end if;
    update public.orders set status='ready', room=call_room where id=result.id returning * into result;
  else
    if operation='join' then
      if request_token is null then raise exception 'Missing request token' using errcode='22023'; end if;
      select * into result from public.orders
      where clinic_request_key=request_token and shop_id=target and created_at>now()-interval '24 hours';
      if found then return jsonb_build_object('number',result.number,'token',result.token); end if;
      if paused then return jsonb_build_object('paused', true); end if;
      if not on_site then
        clean_phone := regexp_replace(coalesce(phone, ''), '[\s().-]', '', 'g');
        if clean_phone !~ '^\+?[0-9]{6,15}$' then return jsonb_build_object('error', 'phone'); end if;
        if not is_open then return jsonb_build_object('error', 'not_open', 'opens', opens); end if;
        if exists (select 1 from public.orders where shop_id=target and remote and guest_phone=clean_phone
                   and created_at>=day_start and status in ('preparing','ready')) then
          return jsonb_build_object('error', 'phone_used');
        end if;
        -- Count again under the lock, so two last-second bookings cannot both pass.
        select count(*) into used from public.orders
        where shop_id=target and remote and created_at>=day_start;
        if used >= quota then return jsonb_build_object('error', 'full'); end if;
      end if;
      if (select count(*) from public.orders where shop_id=target and created_at>now()-interval '1 minute') >= 20
        or (select count(*) from public.orders where shop_id=target and created_at>=day_start) >= 500 then
        return null;
      end if;
    end if;
    if (select count(*) from public.orders where shop_id=target and status in ('preparing','ready') and coalesce(restored_at,created_at)>=day_start) >= 100 then
      return null;
    end if;
    select coalesce(max(number::integer),0) into next_number
    from public.orders where shop_id=target and created_at>=day_start;
    select n into next_number
    from generate_series(1,9999) n
    where not exists (
      select 1 from public.orders o where o.shop_id=target and o.number=n::text
      and (o.status in ('preparing','ready') or o.created_at>=day_start)
    )
    order by case when n>next_number then 0 else 1 end,n limit 1;
    if next_number is null then return null; end if;
    insert into public.orders(shop_id,number,clinic_request_key,remote,guest_phone)
      values(target,next_number::text,case when operation='join' then request_token end,
        operation='join' and not on_site,
        case when operation='join' and not on_site then clean_phone end)
      returning * into result;
  end if;
  if operation='join' then return jsonb_build_object('number',result.number,'token',result.token); end if;
  return jsonb_build_object('id',result.id,'number',result.number,'token',result.token,
    'status',result.status,'created_at',result.created_at,'tracking_code',result.tracking_code,
    'priority',result.priority,'room',result.room);
end;
$$;
revoke all on function clinic_queue_private.run(text, uuid, uuid, text, uuid, text) from public;
grant execute on function clinic_queue_private.run(text, uuid, uuid, text, uuid, text) to anon, authenticated;

create function public.clinic_queue(operation text, branch uuid default null,
  request_token uuid default null, room text default null, here uuid default null,
  phone text default null)
returns jsonb language sql set search_path = '' as $$
  select clinic_queue_private.run(operation, branch, request_token, room, here, phone);
$$;
revoke all on function public.clinic_queue(text, uuid, uuid, text, uuid, text) from public;
grant execute on function public.clinic_queue(text, uuid, uuid, text, uuid, text) to anon, authenticated;

notify pgrst, 'reload schema';
