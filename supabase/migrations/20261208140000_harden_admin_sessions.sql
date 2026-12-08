alter table donut_admin.bootstrap add column invited_user_id uuid references auth.users(id) on delete set null;

alter table donut_admin.members add column approved_email text;
update donut_admin.members m set approved_email = lower(u.email) from auth.users u where u.id = m.user_id;
alter table donut_admin.members alter column approved_email set not null;

create function donut_admin.verified_session()
returns boolean language sql stable security definer set search_path = ''
as $$
    select coalesce(auth.jwt()->>'aal' = 'aal2', false)
        and exists (
            select from auth.sessions s
            where s.user_id = auth.uid()
              and s.id = case when (auth.jwt()->>'session_id') ~* '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$'
                              then (auth.jwt()->>'session_id')::uuid end
              and s.aal::text = 'aal2'
              and (s.not_after is null or s.not_after > now())
              and s.created_at > now() - interval '30 minutes'
        )
        and exists (
            select from auth.mfa_factors f
            where f.user_id = auth.uid() and f.status::text = 'verified' and f.factor_type::text = 'totp'
        );
$$;
revoke all on function donut_admin.verified_session() from public, anon, authenticated;

create or replace function public.donut_admin_member()
returns boolean language sql stable security definer set search_path = ''
as $$
    select exists (
        select from donut_admin.members m join auth.users u on u.id = m.user_id
        where m.user_id = auth.uid() and lower(u.email) = m.approved_email and u.email_confirmed_at is not null
          and (u.banned_until is null or u.banned_until <= now())
    );
$$;

create or replace function public.donut_admin_eligible()
returns boolean language sql stable security definer set search_path = ''
as $$
    select public.donut_admin_member() or exists (
        select from donut_admin.bootstrap b join auth.users u on u.id = b.invited_user_id and lower(u.email) = b.email
        where b.singleton and u.id = auth.uid() and u.invited_at is not null and u.email_confirmed_at is not null
          and nullif(u.encrypted_password, '') is not null
          and (u.banned_until is null or u.banned_until <= now())
    );
$$;

create or replace function public.donut_admin_claim()
returns boolean language plpgsql security definer set search_path = ''
as $$
declare
    approved text;
    owner_id uuid;
begin
    if not donut_admin.verified_session() then return false; end if;
    if public.donut_admin_member() then return true; end if;
    select email, invited_user_id into approved, owner_id from donut_admin.bootstrap where singleton for update;
    if approved is null or owner_id is distinct from auth.uid() or not public.donut_admin_eligible() then return false; end if;
    insert into donut_admin.members(user_id, approved_email) values (owner_id, approved) on conflict do nothing;
    if not public.donut_admin_member() then return false; end if;
    update donut_admin.bootstrap set email = null, invited_user_id = null where singleton;
    return true;
end;
$$;

create or replace function public.donut_admin_allowed()
returns boolean language sql stable security definer set search_path = ''
as $$
    select public.donut_admin_member() and donut_admin.verified_session();
$$;

create table donut_admin.ai_quota (
    actor_id uuid not null,
    bucket bigint not null,
    requests integer not null default 1,
    primary key (actor_id, bucket)
);
alter table donut_admin.ai_quota enable row level security;
revoke all on donut_admin.ai_quota from public, anon, authenticated;

create function public.donut_admin_ai_quota()
returns boolean language plpgsql security definer set search_path = ''
as $$
declare
    minute bigint := floor(extract(epoch from now()) / 60)::bigint;
    accepted integer;
begin
    perform donut_admin.require_access();
    delete from donut_admin.ai_quota where actor_id = auth.uid() and bucket < minute - 10;
    insert into donut_admin.ai_quota as quota (actor_id, bucket) values (auth.uid(), minute)
    on conflict (actor_id, bucket) do update set requests = quota.requests + 1 where quota.requests < 10
    returning requests into accepted;
    return accepted is not null;
end;
$$;
revoke all on function public.donut_admin_ai_quota() from public, anon;
grant execute on function public.donut_admin_ai_quota() to authenticated;
