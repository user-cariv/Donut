create schema if not exists donut_analytics;
revoke all on schema donut_analytics from public, anon, authenticated;

create table if not exists donut_analytics.dashboard_members (
    email text primary key check (email = lower(email))
);

create table if not exists donut_analytics.events (
    day date not null,
    kind text not null check (kind in ('download_click', 'active')),
    product text not null,
    platform text not null,
    version text not null,
    event_id uuid not null,
    primary key (day, kind, product, platform, event_id)
);

create table if not exists donut_analytics.ingest_secret (
    singleton boolean primary key default true check (singleton),
    salt uuid not null default gen_random_uuid()
);
insert into donut_analytics.ingest_secret (singleton) values (true) on conflict do nothing;

create table if not exists donut_analytics.ingest_quota (
    bucket bigint not null,
    client_key text not null,
    submissions integer not null default 1,
    primary key (bucket, client_key)
);

alter table donut_analytics.events enable row level security;
alter table donut_analytics.dashboard_members enable row level security;
alter table donut_analytics.ingest_quota enable row level security;
alter table donut_analytics.ingest_secret enable row level security;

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

create or replace function public.read_donut_analytics()
returns table (
    product text, platform text, version text,
    downloads_30d bigint, active_7d bigint, active_30d bigint
)
language plpgsql stable security definer set search_path = ''
as $$
declare
    today date := (now() at time zone 'UTC')::date;
begin
    if not exists (
        select 1 from auth.users as u
        join donut_analytics.dashboard_members as m on m.email = lower(u.email)
        where u.id = auth.uid() and u.email_confirmed_at is not null
    ) then
        raise exception 'Dashboard access denied' using errcode = '42501';
    end if;

    return query
    with recent as (
        select e.* from donut_analytics.events as e where e.day >= today - 29
    ), latest_active as (
        select distinct on (e.product, e.platform, e.event_id)
            e.product, e.platform, e.version, e.day
        from recent as e where e.kind = 'active'
        order by e.product, e.platform, e.event_id, e.day desc
    ), metrics as (
        select e.product, e.platform, e.version, count(*) as downloads,
            0::bigint as active_recent, 0::bigint as active_month
        from recent as e where e.kind = 'download_click'
        group by e.product, e.platform, e.version
        union all
        select e.product, e.platform, e.version, 0::bigint,
            count(*) filter (where e.day >= today - 6), count(*)
        from latest_active as e group by e.product, e.platform, e.version
    )
    select m.product, m.platform, m.version, sum(m.downloads)::bigint,
        sum(m.active_recent)::bigint, sum(m.active_month)::bigint
    from metrics as m group by m.product, m.platform, m.version
    order by m.product, m.platform, m.version;
end;
$$;

revoke execute on function public.read_donut_analytics() from public, anon;
grant execute on function public.read_donut_analytics() to authenticated;
