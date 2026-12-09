-- Add created_at timestamps to donut_analytics.events and expose a live activity feed RPC for Donut Admin.

alter table donut_analytics.events
    add column if not exists created_at timestamptz not null default now();

create index if not exists idx_donut_analytics_events_created_at
    on donut_analytics.events (created_at desc);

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

revoke all on function public.donut_admin_live_feed(text, integer) from public, anon;
grant execute on function public.donut_admin_live_feed(text, integer) to authenticated;
