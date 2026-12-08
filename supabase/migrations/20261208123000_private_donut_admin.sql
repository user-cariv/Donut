create schema donut_admin;
revoke all on schema donut_admin from public, anon, authenticated;

create table donut_admin.members (
    user_id uuid primary key references auth.users(id) on delete cascade
);
create table donut_admin.bootstrap (
    singleton boolean primary key default true check (singleton),
    email text
);
insert into donut_admin.bootstrap (email)
select case when count(*) = 1 then min(email) end from donut_analytics.dashboard_members;

create table donut_admin.audit (
    id bigint generated always as identity primary key,
    happened_at timestamptz not null default now(),
    actor_id uuid not null,
    target_id uuid,
    action text not null check (action in ('resend_verification', 'reset_password')),
    outcome text not null default 'requested' check (outcome in ('requested', 'sent', 'failed'))
);

alter table donut_admin.members enable row level security;
alter table donut_admin.bootstrap enable row level security;
alter table donut_admin.audit enable row level security;
revoke all on all tables in schema donut_admin from public, anon, authenticated;

create function public.donut_admin_claim()
returns boolean language plpgsql security definer set search_path = ''
as $$
declare
    allowed_email text;
    account_id uuid := auth.uid();
begin
    if coalesce(auth.jwt()->>'aal', '') <> 'aal2' then return false; end if;
    if public.donut_admin_member() then return true; end if;
    if account_id is null then return false; end if;
    select email into allowed_email from donut_admin.bootstrap where singleton for update;
    if allowed_email is null or not exists (
        select from auth.users u where u.id = account_id and lower(u.email) = allowed_email
          and u.email_confirmed_at is not null and (u.banned_until is null or u.banned_until <= now())
    ) then return false; end if;
    insert into donut_admin.members(user_id) values (account_id) on conflict do nothing;
    update donut_admin.bootstrap set email = null where singleton;
    return true;
end;
$$;

create function public.donut_admin_member()
returns boolean language sql stable security definer set search_path = ''
as $$
    select exists (
        select from donut_admin.members m join auth.users u on u.id = m.user_id
        where m.user_id = auth.uid() and u.email_confirmed_at is not null
          and (u.banned_until is null or u.banned_until <= now())
    );
$$;

create function public.donut_admin_eligible()
returns boolean language sql stable security definer set search_path = ''
as $$
    select public.donut_admin_member() or exists (
        select from donut_admin.bootstrap b join auth.users u on lower(u.email) = b.email
        where b.singleton and u.id = auth.uid() and u.email_confirmed_at is not null
          and (u.banned_until is null or u.banned_until <= now())
    );
$$;

create function public.donut_admin_allowed()
returns boolean language sql stable security definer set search_path = ''
as $$
    select coalesce(auth.jwt()->>'aal' = 'aal2', false) and public.donut_admin_member();
$$;

create function donut_admin.require_access()
returns void language plpgsql stable security definer set search_path = ''
as $$
begin
    if not public.donut_admin_allowed() then
        raise exception 'Admin MFA required' using errcode = '42501';
    end if;
end;
$$;

create function public.donut_admin_users(p_search text default '', p_offset integer default 0)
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
                exists (select from donut_admin.members m where m.user_id = u.id) as protected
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

create function public.donut_admin_activity(p_days integer default 30)
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
declare
    today date := (now() at time zone 'UTC')::date;
    days integer := case when p_days in (7, 30, 90) then p_days else 30 end;
    buckets integer := case when days = 7 then 7 else 8 end;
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
        ), trend as (
            select product, platform, bucket, count(distinct event_id) as installs
            from recent where kind = 'active' group by product, platform, bucket
        )
        select coalesce(jsonb_agg(jsonb_build_object('product', t.product, 'platform', t.platform,
            'installs', t.installs, 'downloads', t.downloads,
            'trend', (select jsonb_agg(coalesce(x.installs, 0) order by b.idx)
                from generate_series(0, buckets - 1) b(idx)
                left join trend x on x.product = t.product and x.platform = t.platform and x.bucket = b.idx)
        )), '[]'::jsonb) from totals t
    );
end;
$$;

create function public.donut_admin_audit()
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
begin
    perform donut_admin.require_access();
    return (
        with recent as (
            select a.happened_at as timestamp, a.action, a.outcome, coalesce(actor.email, '') as actor,
                coalesce(target.email, '') as account
            from donut_admin.audit a
            left join auth.users actor on actor.id = a.actor_id
            left join auth.users target on target.id = a.target_id
            order by a.id desc limit 100
        )
        select coalesce(jsonb_agg(to_jsonb(recent) order by recent.timestamp desc), '[]'::jsonb) from recent
    );
end;
$$;

create function public.donut_admin_can_manage(p_target uuid)
returns boolean language sql stable security definer set search_path = ''
as $$
    select public.donut_admin_allowed()
        and exists (select from auth.users u where u.id = p_target and u.email is not null)
        and not exists (select from donut_admin.members m where m.user_id = p_target);
$$;

create function public.donut_admin_log(p_actor uuid, p_target uuid, p_action text)
returns bigint language plpgsql security definer set search_path = ''
as $$
declare
    entry bigint;
begin
    perform pg_advisory_xact_lock(hashtextextended(p_actor::text, 0));
    if not exists (select from donut_admin.members where user_id = p_actor)
        or exists (select from donut_admin.members where user_id = p_target)
    then raise exception 'Account action unavailable' using errcode = '42501'; end if;
    if (select count(*) from donut_admin.audit where actor_id = p_actor and happened_at > now() - interval '5 minutes') >= 10
        or exists (select from donut_admin.audit where target_id = p_target and action = p_action and happened_at > now() - interval '1 minute')
    then raise sqlstate 'PT429' using message = 'Please wait before requesting another email'; end if;
    insert into donut_admin.audit (actor_id, target_id, action)
    values (p_actor, p_target, p_action) returning id into entry;
    return entry;
end;
$$;

create function public.donut_admin_log_result(p_id bigint, p_outcome text)
returns void language sql security definer set search_path = ''
as $$
    update donut_admin.audit set outcome = p_outcome where id = p_id and outcome = 'requested';
$$;

revoke all on function public.donut_admin_claim(), public.donut_admin_member(), public.donut_admin_eligible(), public.donut_admin_allowed(),
    public.donut_admin_users(text, integer), public.donut_admin_activity(integer),
    public.donut_admin_audit(), public.donut_admin_can_manage(uuid) from public, anon;
grant execute on function public.donut_admin_claim(), public.donut_admin_member(), public.donut_admin_eligible(), public.donut_admin_allowed(),
    public.donut_admin_users(text, integer), public.donut_admin_activity(integer),
    public.donut_admin_audit(), public.donut_admin_can_manage(uuid) to authenticated;
revoke all on function donut_admin.require_access(), public.donut_admin_log(uuid, uuid, text),
    public.donut_admin_log_result(bigint, text) from public, anon, authenticated;
grant execute on function public.donut_admin_log(uuid, uuid, text),
    public.donut_admin_log_result(bigint, text) to service_role;

-- Apply the same admin gate to the legacy analytics dashboard.
alter function public.read_donut_analytics() set schema donut_analytics;
revoke all on function donut_analytics.read_donut_analytics() from public, anon, authenticated;
create function public.read_donut_analytics()
returns table (product text, platform text, version text, downloads_30d bigint, active_7d bigint, active_30d bigint)
language plpgsql stable security definer set search_path = ''
as $$
begin
    perform donut_admin.require_access();
    return query select * from donut_analytics.read_donut_analytics();
end;
$$;
revoke all on function public.read_donut_analytics() from public, anon;
grant execute on function public.read_donut_analytics() to authenticated;
