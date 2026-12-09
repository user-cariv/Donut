-- Make Admin MFA configurable (keep all MFA enforcement intact, turned off initially until enabled by the admin).

create table if not exists donut_admin.settings (
    singleton boolean primary key default true check (singleton),
    mfa_required boolean not null default false
);

alter table donut_admin.settings enable row level security;
revoke all on donut_admin.settings from public, anon, authenticated;

insert into donut_admin.settings (singleton, mfa_required)
values (true, false)
on conflict (singleton) do update set mfa_required = false;

create or replace function donut_admin.mfa_is_required()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
    select coalesce((select s.mfa_required from donut_admin.settings s where s.singleton limit 1), false);
$$;

revoke all on function donut_admin.mfa_is_required() from public, anon, authenticated;

create or replace function donut_admin.verified_session()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
    select exists (
        select from auth.sessions s
        where s.user_id = auth.uid()
          and s.id = case when (auth.jwt()->>'session_id') ~* '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$'
                          then (auth.jwt()->>'session_id')::uuid end
          and (s.not_after is null or s.not_after > now())
          and s.created_at > now() - interval '30 minutes'
          and (
              not donut_admin.mfa_is_required()
              or (
                  coalesce(auth.jwt()->>'aal' = 'aal2', false)
                  and s.aal::text = 'aal2'
                  and exists (
                      select from auth.mfa_factors f
                      where f.user_id = auth.uid() and f.status::text = 'verified' and f.factor_type::text = 'totp'
                  )
              )
          )
    );
$$;

revoke all on function donut_admin.verified_session() from public, anon, authenticated;

create or replace function public.donut_admin_mfa_required()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
    select case when public.donut_admin_eligible() then donut_admin.mfa_is_required() else true end;
$$;

create or replace function public.donut_admin_set_mfa_required(p_required boolean)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
    perform donut_admin.require_access();
    insert into donut_admin.settings (singleton, mfa_required)
    values (true, coalesce(p_required, false))
    on conflict (singleton) do update set mfa_required = excluded.mfa_required;
    return donut_admin.mfa_is_required();
end;
$$;

revoke all on function public.donut_admin_mfa_required(), public.donut_admin_set_mfa_required(boolean) from public, anon;
grant execute on function public.donut_admin_mfa_required(), public.donut_admin_set_mfa_required(boolean) to authenticated;
