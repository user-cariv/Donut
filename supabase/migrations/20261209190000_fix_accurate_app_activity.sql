-- Fix inaccurate timestamps/session counts from the initial attendance_sync backfill,
-- separate historical synced accounts from real live tracked sessions, and keep Live feed strictly real-time.

alter table public.user_app_activity
    add column if not exists tracking_mode text not null default 'live'
    check (tracking_mode in ('live', 'synced_backfill'));

-- Identify rows created solely by the 20261209150000 backfill (never touched by a real live session yet)
-- and reset their misleading revision-based session counts and 13:18 UTC backfill timestamps.
update public.user_app_activity a
set tracking_mode = 'synced_backfill',
    active_sessions = 0,
    last_seen_at = coalesce(u.last_sign_in_at, u.created_at, a.first_seen_at)
from public.attendance_sync s
join auth.users u on u.id = s.user_id
where a.user_id = s.user_id
  and a.product = 'attendance'
  and a.platform = 'web'
  and a.active_sessions = greatest(coalesce(s.revision, 1), 1)
  and a.last_seen_at between timestamptz '2026-12-09T13:15:00Z' and timestamptz '2026-12-09T13:25:00Z';

-- Remove synthetic anonymous attendance backfill events for untouched synced_backfill rows.
delete from donut_analytics.events e
using public.user_app_activity a
where e.product = 'attendance'
  and e.kind = 'active'
  and a.product = 'attendance'
  and a.tracking_mode = 'synced_backfill'
  and e.event_id = donut_analytics.user_event_uuid(a.user_id, a.product, a.platform);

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
            user_id, product, platform, active_sessions, download_clicks, last_version, first_seen_at, last_seen_at, tracking_mode
        )
        values (v_user, p_product, p_platform, 1, 0, v_version, now(), now(), 'live')
        on conflict (user_id, product, platform) do update
        set active_sessions = case
                when public.user_app_activity.tracking_mode = 'synced_backfill'
                  or public.user_app_activity.active_sessions = 0
                  or public.user_app_activity.last_seen_at < now() - interval '10 minutes'
                then greatest(public.user_app_activity.active_sessions, 0) + 1
                else public.user_app_activity.active_sessions
            end,
            tracking_mode = 'live',
            last_version = case when v_version <> '' then v_version else public.user_app_activity.last_version end,
            last_seen_at = now();

        v_event_id := donut_analytics.user_event_uuid(v_user, p_product, p_platform);
        if v_event_id is not null then
            insert into donut_analytics.events (day, kind, product, platform, version, event_id, created_at)
            values (
                (now() at time zone 'UTC')::date,
                'active',
                p_product,
                p_platform,
                case when v_version <> '' then v_version else '1.0' end,
                v_event_id,
                now()
            )
            on conflict (day, kind, product, platform, event_id) do nothing;
        end if;
    else
        insert into public.user_app_activity (
            user_id, product, platform, active_sessions, download_clicks, last_version, first_seen_at, last_seen_at, last_download_at, tracking_mode
        )
        values (v_user, p_product, p_platform, 0, 1, v_version, now(), now(), now(), 'live')
        on conflict (user_id, product, platform) do update
        set download_clicks = public.user_app_activity.download_clicks + 1,
            tracking_mode = 'live',
            last_version = case when v_version <> '' then v_version else public.user_app_activity.last_version end,
            last_download_at = now(),
            last_seen_at = greatest(public.user_app_activity.last_seen_at, now());
    end if;
end;
$$;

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
          and a.tracking_mode = 'live'
          and a.last_seen_at >= now() - interval '15 minutes'
    ) then
        v_platform := 'mobile-web';
    else
        v_platform := 'web';
    end if;

    insert into public.user_app_activity (
        user_id, product, platform, active_sessions, download_clicks, last_version, first_seen_at, last_seen_at, tracking_mode
    )
    values (new.user_id, 'attendance', v_platform, 1, 0, '1.0', now(), now(), 'live')
    on conflict (user_id, product, platform) do update
    set active_sessions = case
            when public.user_app_activity.tracking_mode = 'synced_backfill'
              or public.user_app_activity.active_sessions = 0
            then 1
            else public.user_app_activity.active_sessions
        end,
        tracking_mode = 'live',
        last_seen_at = now();

    v_event_id := donut_analytics.user_event_uuid(new.user_id, 'attendance', v_platform);
    if v_event_id is not null then
        insert into donut_analytics.events (day, kind, product, platform, version, event_id, created_at)
        values ((now() at time zone 'UTC')::date, 'active', 'attendance', v_platform, '1.0', v_event_id, now())
        on conflict (day, kind, product, platform, event_id) do nothing;
    end if;

    return new;
end;
$$;

create or replace function public.sync_attendance_activity_from_push()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
    v_event_id uuid;
begin
    insert into public.user_app_activity (
        user_id, product, platform, active_sessions, download_clicks, last_version, first_seen_at, last_seen_at, tracking_mode
    )
    values (new.user_id, 'attendance', 'mobile-web', 1, 0, '1.0', now(), now(), 'live')
    on conflict (user_id, product, platform) do update
    set active_sessions = greatest(public.user_app_activity.active_sessions, 1),
        tracking_mode = 'live',
        last_seen_at = now();

    v_event_id := donut_analytics.user_event_uuid(new.user_id, 'attendance', 'mobile-web');
    if v_event_id is not null then
        insert into donut_analytics.events (day, kind, product, platform, version, event_id, created_at)
        values ((now() at time zone 'UTC')::date, 'active', 'attendance', 'mobile-web', '1.0', v_event_id, now())
        on conflict (day, kind, product, platform, event_id) do nothing;
    end if;

    return new;
end;
$$;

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
                count(distinct a.user_id) filter (where (a.active_sessions > 0 or a.tracking_mode = 'synced_backfill') and a.last_seen_at >= since_ts) as active_users,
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
                a.tracking_mode,
                case
                    when a.tracking_mode = 'synced_backfill' then 'synced'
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
                  ((a.active_sessions > 0 or a.tracking_mode = 'synced_backfill') and a.last_seen_at >= since_ts)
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
            'tracking_mode', e.tracking_mode,
            'usage_type', e.usage_type
        ) order by (e.tracking_mode = 'live') desc, e.recent_at desc, e.email asc), '[]'::jsonb)
        from entries e
    );
end;
$$;

create or replace function public.donut_admin_live_feed(p_product text default null, p_limit integer default 30)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    prod text := nullif(trim(coalesce(p_product, '')), '');
    row_limit integer := greatest(1, least(coalesce(p_limit, 30), 60));
begin
    perform donut_admin.require_access();

    return (
        with user_events as (
            select
                'account'::text as source,
                a.product,
                a.platform,
                case when a.last_download_at is not null and a.last_download_at >= a.last_seen_at then 'download_click'
                     when a.active_sessions > 0 then 'active'
                     else 'download_click'
                end as kind,
                u.email,
                left(coalesce(nullif(u.raw_user_meta_data->>'full_name', ''), nullif(u.raw_user_meta_data->>'name', '')), 100) as name,
                a.active_sessions,
                a.download_clicks,
                a.last_version as version,
                greatest(a.last_seen_at, coalesce(a.last_download_at, a.last_seen_at)) as happened_at
            from public.user_app_activity a
            join auth.users u on u.id = a.user_id
            where u.email is not null
              and a.tracking_mode = 'live'
              and (prod is null or a.product = prod)
        ),
        telemetry_events as (
            select
                case when e.kind = 'download_click' then 'download'::text else 'device'::text end as source,
                e.product,
                e.platform,
                e.kind,
                null::text as email,
                null::text as name,
                0::bigint as active_sessions,
                case when e.kind = 'download_click' then 1::bigint else 0::bigint end as download_clicks,
                e.version,
                e.created_at as happened_at
            from donut_analytics.events e
            where (prod is null or e.product = prod)
              and e.day >= (now() at time zone 'UTC')::date - 30
              and not (e.product = 'attendance' and e.kind = 'active')
        ),
        combined as (
            select * from user_events
            union all
            select * from telemetry_events
        )
        select coalesce(jsonb_agg(jsonb_build_object(
            'source', c.source,
            'product', c.product,
            'platform', c.platform,
            'kind', c.kind,
            'email', c.email,
            'name', c.name,
            'active_sessions', c.active_sessions,
            'download_clicks', c.download_clicks,
            'version', c.version,
            'happened_at', c.happened_at
        ) order by c.happened_at desc), '[]'::jsonb)
        from (
            select * from combined
            order by happened_at desc
            limit row_limit
        ) c
    );
end;
$$;
