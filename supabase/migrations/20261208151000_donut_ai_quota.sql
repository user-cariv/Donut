create schema if not exists donut_ai;
revoke all on schema donut_ai from public, anon, authenticated;

create table donut_ai.usage (
    user_id uuid not null,
    day date not null,
    requests integer not null,
    primary key (user_id, day)
);
alter table donut_ai.usage enable row level security;

create function public.donut_ai_take_request(p_user uuid)
returns boolean language plpgsql security definer set search_path = ''
as $$
declare
    today date := (now() at time zone 'UTC')::date;
begin
    if p_user is null or not exists (select from auth.users where id = p_user and email_confirmed_at is not null)
    then return false; end if;
    perform pg_advisory_xact_lock(hashtext('donut-ai-daily-quota'));
    delete from donut_ai.usage where day < today;
    if (select coalesce(sum(requests), 0) from donut_ai.usage where day = today) >= 300
        or exists (select from donut_ai.usage where user_id = p_user and day = today and requests >= 20)
    then return false; end if;
    insert into donut_ai.usage as counters values (p_user, today, 1)
    on conflict (user_id, day) do update set requests = counters.requests + 1;
    return true;
end;
$$;
revoke all on function public.donut_ai_take_request(uuid) from public, anon, authenticated;
grant execute on function public.donut_ai_take_request(uuid) to service_role;
