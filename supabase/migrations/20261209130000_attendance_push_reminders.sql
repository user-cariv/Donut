-- Store mobile Web Push subscriptions for Donut Attendance class-time reminders.

create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

create table if not exists public.attendance_push_subscriptions (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users (id) on delete cascade,
    endpoint text not null check (char_length(endpoint) between 10 and 2048),
    p256dh text not null check (char_length(p256dh) between 10 and 512),
    auth text not null check (char_length(auth) between 10 and 256),
    timezone text not null default 'UTC' check (char_length(timezone) between 1 and 100),
    enabled boolean not null default true,
    updated_at timestamptz not null default now(),
    unique (user_id, endpoint)
);

alter table public.attendance_push_subscriptions enable row level security;
revoke all on public.attendance_push_subscriptions from public, anon, authenticated;
grant select, insert, update, delete on public.attendance_push_subscriptions to authenticated;

create policy attendance_push_subscriptions_own on public.attendance_push_subscriptions
    for all to authenticated
    using ((select auth.uid()) = user_id)
    with check ((select auth.uid()) = user_id);

do $$
begin
    alter publication supabase_realtime add table public.attendance_push_subscriptions;
exception
    when duplicate_object then null;
end $$;

create table if not exists private.attendance_push_deliveries (
    user_id uuid not null references auth.users (id) on delete cascade,
    delivery_key text not null,
    sent_at timestamptz not null default now(),
    primary key (user_id, delivery_key)
);

alter table private.attendance_push_deliveries enable row level security;
revoke all on private.attendance_push_deliveries from public, anon, authenticated;

create or replace function private.dispatch_attendance_reminders()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    cron_secret text;
begin
    select decrypted_secret
      into cron_secret
      from vault.decrypted_secrets
     where name = 'attendance_cron_push_secret'
     limit 1;

    if cron_secret is null or cron_secret = '' then
        return;
    end if;

    perform net.http_post(
        url := 'https://qigzqfntaokxnsfcejiy.supabase.co/functions/v1/attendance-reminders',
        headers := jsonb_build_object(
            'Content-Type', 'application/json',
            'x-cron-secret', cron_secret
        ),
        body := '{}'::jsonb,
        timeout_milliseconds := 10000
    );
end;
$$;

revoke all on function private.dispatch_attendance_reminders() from public, anon, authenticated;

do $$
declare
    existing_job_id bigint;
begin
    select jobid into existing_job_id from cron.job where jobname = 'donut-attendance-reminders';
    if existing_job_id is not null then
        perform cron.unschedule(existing_job_id);
    end if;
    perform cron.schedule(
        'donut-attendance-reminders',
        '* * * * *',
        'select private.dispatch_attendance_reminders();'
    );
end $$;
