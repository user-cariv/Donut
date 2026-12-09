-- Track per-account app usage accurately across all Donut apps, including Donut Attendance,
-- and expose per-app user breakdowns to Donut Admin.

alter table public.attendance_sync
    add column if not exists updated_at timestamptz not null default now();

create or replace function public.touch_attendance_sync_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
    new.updated_at := pg_catalog.now();
    return new;
end;
$$;

drop trigger if exists trg_attendance_sync_updated_at on public.attendance_sync;
create trigger trg_attendance_sync_updated_at
    before insert or update on public.attendance_sync
    for each row
    execute function public.touch_attendance_sync_updated_at();

create table if not exists public.user_app_activity (
    user_id uuid not null references auth.users (id) on delete cascade,
    product text not null check (product in ('convert', 'island', 'boost', 'ad-blocker', 'attendance')),
    platform text not null check (platform in ('windows', 'macos', 'android', 'browser-extension', 'web', 'mobile-web')),
    active_sessions bigint not null default 0,
    download_clicks bigint not null default 0,
    last_version text not null default '',
    first_seen_at timestamptz not null default now(),
    last_seen_at timestamptz not null default now(),
    last_download_at timestamptz,
    primary key (user_id, product, platform)
);

create index if not exists idx_user_app_activity_product_seen
    on public.user_app_activity (product, last_seen_at desc);

alter table public.user_app_activity enable row level security;
revoke all on public.user_app_activity from public, anon, authenticated;
grant select on public.user_app_activity to authenticated;

drop policy if exists user_app_activity_read_own on public.user_app_activity;
create policy user_app_activity_read_own on public.user_app_activity
    for select to authenticated
    using ((select auth.uid()) = user_id);

-- Allow Donut Attendance web and mobile-web events in anonymous product analytics too.
create or replace function public.record_donut_analytics(
    p_kind text, p_product text, p_platform text, p_version text, p_event_id uuid
) returns void
language plpgsql security definer set search_path = ''
as $$
declare
    bucket_now bigint := floor(extract(epoch from now()) / 600)::bigint;
    headers jsonb := coalesce(nullif(current_setting('request.headers', true), ''), '{}')::jsonb;
    address text := coalesce(nullif(headers->>'cf-connecting-ip', ''), 'unavailable');
    submitted integer;
begin
    if p_kind is null or p_kind not in ('download_click', 'active') or p_event_id is null
        or not coalesce(case p_product
            when 'convert' then p_platform in ('windows', 'macos', 'android')
            when 'island' then p_platform in ('windows', 'macos')
            when 'boost' then p_platform in ('windows', 'macos', 'browser-extension')
            when 'ad-blocker' then p_platform in ('windows', 'macos', 'browser-extension')
            when 'attendance' then p_platform in ('web', 'mobile-web')
            else false
        end, false)
        or p_version is null or p_version !~ '^([0-9]{1,8}(\.[0-9]{1,8}){1,3})?$'
        or (p_kind = 'active' and p_version = '')
    then
        raise exception 'Invalid analytics event' using errcode = '22023';
    end if;

    insert into donut_analytics.ingest_quota as quota (bucket, client_key)
    select bucket_now, md5(salt::text || bucket_now::text || left(address, 128))
    from donut_analytics.ingest_secret where singleton
    on conflict (bucket, client_key)
    do update set submissions = quota.submissions + 1 where quota.submissions < 240
    returning submissions into submitted;
    if submitted is null then
        raise sqlstate 'PT429' using message = 'Analytics request limit reached';
    end if;

    if random() < 0.01 then
        delete from donut_analytics.ingest_quota where bucket < bucket_now - 6;
        delete from donut_analytics.events where day < (now() at time zone 'UTC')::date - 90;
    end if;

    insert into donut_analytics.events (day, kind, product, platform, version, event_id)
    values ((now() at time zone 'UTC')::date, p_kind, p_product, p_platform, p_version, p_event_id)
    on conflict (day, kind, product, platform, event_id) do nothing;
end;
$$;

revoke execute on function public.record_donut_analytics(text, text, text, text, uuid) from public;
grant execute on function public.record_donut_analytics(text, text, text, text, uuid) to anon, authenticated;

-- Helper: derive an irreversible daily analytics event UUID for a signed-in user+product+platform.
create or replace function donut_analytics.user_event_uuid(p_user_id uuid, p_product text, p_platform text)
returns uuid
language sql stable security definer set search_path = ''
as $$
    with salted as (
        select md5(s.salt::text || ':' || p_user_id::text || ':' || p_product || ':' || p_platform) as h
        from donut_analytics.ingest_secret s
        where s.singleton
        limit 1
    )
    select (
        substr(h, 1, 8) || '-' ||
        substr(h, 9, 4) || '-' ||
        '4' || substr(h, 14, 3) || '-' ||
        '8' || substr(h, 18, 3) || '-' ||
        substr(h, 21, 12)
    )::uuid
    from salted;
$$;

revoke all on function donut_analytics.user_event_uuid(uuid, text, text) from public, anon, authenticated;

-- Signed-in user app activity recorder (called directly by Donut Attendance & signed-in downloads).
create or replace function public.record_user_app_activity(
    p_product text,
    p_platform text,
    p_kind text default 'active',
    p_version text default ''
) returns void
language plpgsql security definer set search_path = ''
as $$
declare
    v_user uuid := auth.uid();
    v_version text := coalesce(left(p_version, 32), '');
    v_event_id uuid;
begin
    if v_user is null then
        raise exception 'Authentication required' using errcode = '42501';
    end if;

    if p_kind is null or p_kind not in ('active', 'download_click')
        or not coalesce(case p_product
            when 'convert' then p_platform in ('windows', 'macos', 'android')
            when 'island' then p_platform in ('windows', 'macos')
            when 'boost' then p_platform in ('windows', 'macos', 'browser-extension')
            when 'ad-blocker' then p_platform in ('windows', 'macos', 'browser-extension')
            when 'attendance' then p_platform in ('web', 'mobile-web')
            else false
        end, false)
        or v_version !~ '^([0-9]{1,8}(\.[0-9]{1,8}){1,3})?$'
    then
        raise exception 'Invalid app activity event' using errcode = '22023';
    end if;

    if p_kind = 'active' then
        insert into public.user_app_activity (
            user_id, product, platform, active_sessions, download_clicks, last_version, first_seen_at, last_seen_at
        )
        values (v_user, p_product, p_platform, 1, 0, v_version, now(), now())
        on conflict (user_id, product, platform) do update
        set active_sessions = case
                when public.user_app_activity.active_sessions = 0
                  or public.user_app_activity.last_seen_at < now() - interval '10 minutes'
                then public.user_app_activity.active_sessions + 1
                else public.user_app_activity.active_sessions
            end,
            last_version = case when v_version <> '' then v_version else public.user_app_activity.last_version end,
            last_seen_at = now();

        v_event_id := donut_analytics.user_event_uuid(v_user, p_product, p_platform);
        if v_event_id is not null then
            insert into donut_analytics.events (day, kind, product, platform, version, event_id)
            values (
                (now() at time zone 'UTC')::date,
                'active',
                p_product,
                p_platform,
                case when v_version <> '' then v_version else '1.0' end,
                v_event_id
            )
            on conflict (day, kind, product, platform, event_id) do nothing;
        end if;
    else
        insert into public.user_app_activity (
            user_id, product, platform, active_sessions, download_clicks, last_version, first_seen_at, last_seen_at, last_download_at
        )
        values (v_user, p_product, p_platform, 0, 1, v_version, now(), now(), now())
        on conflict (user_id, product, platform) do update
        set download_clicks = public.user_app_activity.download_clicks + 1,
            last_version = case when v_version <> '' then v_version else public.user_app_activity.last_version end,
            last_download_at = now(),
            last_seen_at = greatest(public.user_app_activity.last_seen_at, now());
    end if;
end;
$$;

revoke all on function public.record_user_app_activity(text, text, text, text) from public, anon;
grant execute on function public.record_user_app_activity(text, text, text, text) to authenticated;

-- Sync Donut Attendance tables into user_app_activity automatically so every Attendance user is tracked accurately.
create or replace function public.sync_attendance_activity_from_sync()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
    v_platform text;
    v_event_id uuid;
begin
    if exists (
        select 1 from public.user_app_activity a
        where a.user_id = new.user_id
          and a.product = 'attendance'
          and a.platform = 'mobile-web'
          and a.last_seen_at >= now() - interval '2 minutes'
    ) then
        v_platform := 'mobile-web';
    else
        v_platform := 'web';
    end if;

    insert into public.user_app_activity (
        user_id, product, platform, active_sessions, download_clicks, last_version, first_seen_at, last_seen_at
    )
    values (new.user_id, 'attendance', v_platform, greatest(coalesce(new.revision, 1), 1), 0, '1.0', now(), now())
    on conflict (user_id, product, platform) do update
    set active_sessions = greatest(public.user_app_activity.active_sessions, 1),
        last_seen_at = now();

    v_event_id := donut_analytics.user_event_uuid(new.user_id, 'attendance', v_platform);
    if v_event_id is not null then
        insert into donut_analytics.events (day, kind, product, platform, version, event_id)
        values ((now() at time zone 'UTC')::date, 'active', 'attendance', v_platform, '1.0', v_event_id)
        on conflict (day, kind, product, platform, event_id) do nothing;
    end if;

    return new;
end;
$$;

drop trigger if exists trg_attendance_sync_user_activity on public.attendance_sync;
create trigger trg_attendance_sync_user_activity
    after insert or update on public.attendance_sync
    for each row
    execute function public.sync_attendance_activity_from_sync();

create or replace function public.sync_attendance_activity_from_push()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
    v_event_id uuid;
begin
    insert into public.user_app_activity (
        user_id, product, platform, active_sessions, download_clicks, last_version, first_seen_at, last_seen_at
    )
    values (new.user_id, 'attendance', 'mobile-web', 1, 0, '1.0', now(), now())
    on conflict (user_id, product, platform) do update
    set active_sessions = greatest(public.user_app_activity.active_sessions, 1),
        last_seen_at = now();

    v_event_id := donut_analytics.user_event_uuid(new.user_id, 'attendance', 'mobile-web');
    if v_event_id is not null then
        insert into donut_analytics.events (day, kind, product, platform, version, event_id)
        values ((now() at time zone 'UTC')::date, 'active', 'attendance', 'mobile-web', '1.0', v_event_id)
        on conflict (day, kind, product, platform, event_id) do nothing;
    end if;

    return new;
end;
$$;

drop trigger if exists trg_attendance_push_user_activity on public.attendance_push_subscriptions;
create trigger trg_attendance_push_user_activity
    after insert or update on public.attendance_push_subscriptions
    for each row
    execute function public.sync_attendance_activity_from_push();

-- Backfill existing Donut Attendance users from attendance_sync and attendance_push_subscriptions.
insert into public.user_app_activity (
    user_id, product, platform, active_sessions, download_clicks, last_version, first_seen_at, last_seen_at
)
select
    s.user_id,
    'attendance',
    'web',
    greatest(coalesce(s.revision, 1), 1),
    0,
    '1.0',
    coalesce(u.created_at, s.updated_at, now()),
    coalesce(s.updated_at, u.last_sign_in_at, u.created_at, now())
from public.attendance_sync s
left join auth.users u on u.id = s.user_id
on conflict (user_id, product, platform) do update
set active_sessions = greatest(public.user_app_activity.active_sessions, excluded.active_sessions),
    last_seen_at = greatest(public.user_app_activity.last_seen_at, excluded.last_seen_at);

insert into public.user_app_activity (
    user_id, product, platform, active_sessions, download_clicks, last_version, first_seen_at, last_seen_at
)
select
    p.user_id,
    'attendance',
    'mobile-web',
    count(*)::bigint,
    0,
    '1.0',
    min(p.updated_at),
    max(p.updated_at)
from public.attendance_push_subscriptions p
group by p.user_id
on conflict (user_id, product, platform) do update
set active_sessions = greatest(public.user_app_activity.active_sessions, excluded.active_sessions),
    last_seen_at = greatest(public.user_app_activity.last_seen_at, excluded.last_seen_at);

-- Backfill Donut Attendance events into donut_analytics.events for existing accounts.
insert into donut_analytics.events (day, kind, product, platform, version, event_id)
select
    greatest(least((a.last_seen_at at time zone 'UTC')::date, (now() at time zone 'UTC')::date), (now() at time zone 'UTC')::date - 89),
    'active',
    a.product,
    a.platform,
    '1.0',
    donut_analytics.user_event_uuid(a.user_id, a.product, a.platform)
from public.user_app_activity a
where a.product = 'attendance'
  and a.active_sessions > 0
  and donut_analytics.user_event_uuid(a.user_id, a.product, a.platform) is not null
on conflict (day, kind, product, platform, event_id) do nothing;

-- Enrich donut_admin_activity with accurate signed-in active_users and download_users per product & platform.
create or replace function public.donut_admin_activity(p_days integer default 30)
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
declare
    today date := (now() at time zone 'UTC')::date;
    days integer := case when p_days in (7, 30, 90) then p_days else 30 end;
    buckets integer := case when days = 7 then 7 else 8 end;
    since_ts timestamptz := now() - make_interval(days => case when p_days in (7, 30, 90) then p_days else 30 end);
begin
    perform donut_admin.require_access();
    return (
        with recent as (
            select e.*, ((e.day - (today - days + 1)) * buckets / days) as bucket
            from donut_analytics.events e
            where e.day between today - days + 1 and today
        ), totals as (
            select product, platform,
                count(distinct event_id) filter (where kind = 'active') as installs,
                count(*) filter (where kind = 'download_click') as downloads
            from recent group by product, platform
        ), user_totals as (
            select a.product, a.platform,
                count(distinct a.user_id) filter (where a.active_sessions > 0 and a.last_seen_at >= since_ts) as active_users,
                count(distinct a.user_id) filter (where a.download_clicks > 0 and a.last_download_at >= since_ts) as download_users
            from public.user_app_activity a
            join auth.users u on u.id = a.user_id
            where u.email is not null
            group by a.product, a.platform
        ), pairs as (
            select product, platform from totals
            union
            select product, platform from user_totals
            where active_users > 0 or download_users > 0
        ), trend as (
            select product, platform, bucket, count(distinct event_id) as installs
            from recent where kind = 'active' group by product, platform, bucket
        )
        select coalesce(jsonb_agg(jsonb_build_object(
            'product', p.product,
            'platform', p.platform,
            'installs', coalesce(t.installs, 0),
            'downloads', coalesce(t.downloads, 0),
            'active_users', coalesce(ut.active_users, 0),
            'download_users', coalesce(ut.download_users, 0),
            'trend', (select jsonb_agg(coalesce(x.installs, 0) order by b.idx)
                from generate_series(0, buckets - 1) b(idx)
                left join trend x on x.product = p.product and x.platform = p.platform and x.bucket = b.idx)
        )), '[]'::jsonb)
        from pairs p
        left join totals t on t.product = p.product and t.platform = p.platform
        left join user_totals ut on ut.product = p.product and ut.platform = p.platform
    );
end;
$$;

-- Return the exact signed-in users using or downloading each product for the Admin dashboard & Donut AI.
create or replace function public.donut_admin_product_users(p_product text default null, p_days integer default 30)
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
declare
    days integer := case when p_days in (7, 30, 90) then p_days else 30 end;
    since_ts timestamptz := now() - make_interval(days => case when p_days in (7, 30, 90) then p_days else 30 end);
    prod text := nullif(trim(coalesce(p_product, '')), '');
begin
    perform donut_admin.require_access();
    return (
        with entries as (
            select
                u.id as user_id,
                u.email,
                left(coalesce(nullif(u.raw_user_meta_data->>'full_name', ''), nullif(u.raw_user_meta_data->>'name', '')), 100) as name,
                a.product,
                a.platform,
                a.active_sessions,
                a.download_clicks,
                a.last_seen_at,
                a.last_download_at,
                case
                    when a.active_sessions > 0 and a.download_clicks > 0 then 'active_and_download'
                    when a.active_sessions > 0 then 'active'
                    else 'download'
                end as usage_type,
                greatest(a.last_seen_at, coalesce(a.last_download_at, a.last_seen_at)) as recent_at
            from public.user_app_activity a
            join auth.users u on u.id = a.user_id
            where u.email is not null
              and (prod is null or a.product = prod)
              and (
                  (a.active_sessions > 0 and a.last_seen_at >= since_ts)
                  or (a.download_clicks > 0 and a.last_download_at >= since_ts)
              )
        )
        select coalesce(jsonb_agg(jsonb_build_object(
            'user_id', e.user_id,
            'email', e.email,
            'name', e.name,
            'product', e.product,
            'platform', e.platform,
            'active_sessions', e.active_sessions,
            'download_clicks', e.download_clicks,
            'last_seen_at', e.last_seen_at,
            'last_download_at', e.last_download_at,
            'usage_type', e.usage_type
        ) order by e.recent_at desc, e.email asc), '[]'::jsonb)
        from entries e
    );
end;
$$;

-- Include each user's used/downloaded apps in donut_admin_users.
create or replace function public.donut_admin_users(p_search text default '', p_offset integer default 0)
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
declare
    search text := left(lower(coalesce(p_search, '')), 160);
begin
    perform donut_admin.require_access();
    return (
        with matches as (
            select u.id, u.email,
                left(coalesce(nullif(u.raw_user_meta_data->>'full_name', ''), nullif(u.raw_user_meta_data->>'name', '')), 100) as name,
                u.email_confirmed_at as verified_at, u.created_at as joined, u.last_sign_in_at as last_sign_in,
                exists (select from donut_admin.members m where m.user_id = u.id) as protected,
                coalesce((
                    select jsonb_agg(jsonb_build_object(
                        'product', a.product,
                        'platform', a.platform,
                        'active_sessions', a.active_sessions,
                        'download_clicks', a.download_clicks,
                        'last_seen_at', a.last_seen_at,
                        'last_download_at', a.last_download_at
                    ) order by a.last_seen_at desc, a.product asc, a.platform asc)
                    from public.user_app_activity a
                    where a.user_id = u.id
                ), '[]'::jsonb) as apps
            from auth.users u
            where u.email is not null and (search = '' or strpos(lower(u.email), search) > 0
                or strpos(lower(coalesce(u.raw_user_meta_data->>'full_name', u.raw_user_meta_data->>'name', '')), search) > 0)
        ), page as (
            select * from matches order by joined desc, id limit 40 offset greatest(0, least(coalesce(p_offset, 0), 100000))
        )
        select jsonb_build_object(
            'users', coalesce((select jsonb_agg(to_jsonb(page) order by joined desc, id) from page), '[]'::jsonb),
            'total', (select count(*) from matches)
        )
    );
end;
$$;

revoke all on function public.donut_admin_product_users(text, integer) from public, anon;
grant execute on function public.donut_admin_product_users(text, integer) to authenticated;
