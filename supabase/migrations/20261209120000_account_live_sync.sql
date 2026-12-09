-- Sync Donut AI chat state, user preferences, and Attendance file attachments in the user's account.

create table if not exists public.donut_ai_state (
    user_id uuid primary key references auth.users (id) on delete cascade,
    updated_at timestamptz not null default now(),
    state jsonb not null default '{}'::jsonb check (
        jsonb_typeof(state) = 'object'
        and octet_length(state::text) <= 262144
    )
);

alter table public.donut_ai_state enable row level security;
revoke all on public.donut_ai_state from public, anon, authenticated;
grant select, insert, update, delete on public.donut_ai_state to authenticated;

create policy donut_ai_state_own on public.donut_ai_state
    for all to authenticated
    using ((select auth.uid()) = user_id)
    with check ((select auth.uid()) = user_id);

create table if not exists public.account_preferences (
    user_id uuid primary key references auth.users (id) on delete cascade,
    theme text not null default 'auto' check (theme in ('auto', 'light', 'dark')),
    boost_currency text not null default 'INR' check (boost_currency ~ '^[A-Z]{3}$'),
    updated_at timestamptz not null default now()
);

alter table public.account_preferences enable row level security;
revoke all on public.account_preferences from public, anon, authenticated;
grant select, insert, update, delete on public.account_preferences to authenticated;

create policy account_preferences_own on public.account_preferences
    for all to authenticated
    using ((select auth.uid()) = user_id)
    with check ((select auth.uid()) = user_id);

do $$
begin
    alter publication supabase_realtime add table public.attendance_sync;
exception
    when duplicate_object then null;
end $$;

do $$
begin
    alter publication supabase_realtime add table public.donut_ai_state;
exception
    when duplicate_object then null;
end $$;

do $$
begin
    alter publication supabase_realtime add table public.account_preferences;
exception
    when duplicate_object then null;
end $$;

insert into storage.buckets (id, name, public, file_size_limit)
values ('attendance-files', 'attendance-files', false, 26214400)
on conflict (id) do update set public = false, file_size_limit = 26214400;

create policy attendance_files_select_own on storage.objects
    for select to authenticated
    using (
        bucket_id = 'attendance-files'
        and (storage.foldername(name))[1] = (select auth.uid())::text
    );

create policy attendance_files_insert_own on storage.objects
    for insert to authenticated
    with check (
        bucket_id = 'attendance-files'
        and (storage.foldername(name))[1] = (select auth.uid())::text
    );

create policy attendance_files_update_own on storage.objects
    for update to authenticated
    using (
        bucket_id = 'attendance-files'
        and (storage.foldername(name))[1] = (select auth.uid())::text
    )
    with check (
        bucket_id = 'attendance-files'
        and (storage.foldername(name))[1] = (select auth.uid())::text
    );

create policy attendance_files_delete_own on storage.objects
    for delete to authenticated
    using (
        bucket_id = 'attendance-files'
        and (storage.foldername(name))[1] = (select auth.uid())::text
    );
