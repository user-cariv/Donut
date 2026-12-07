create table public.attendance_sync (
    user_id uuid primary key references auth.users (id) on delete cascade,
    revision bigint not null default 1 check (revision > 0),
    payload jsonb not null check (
        jsonb_typeof(payload) = 'object'
        and payload ? 'subjects'
        and jsonb_typeof(payload -> 'subjects') = 'object'
        and octet_length(payload::text) <= 1048576
    )
);

alter table public.attendance_sync enable row level security;

revoke all on public.attendance_sync from public, anon, authenticated;
grant select, insert, update (revision, payload) on public.attendance_sync to authenticated;

create policy attendance_read_own on public.attendance_sync
    for select to authenticated
    using ((select auth.uid()) = user_id);

create policy attendance_insert_own on public.attendance_sync
    for insert to authenticated
    with check ((select auth.uid()) = user_id and revision = 1);

create policy attendance_update_own on public.attendance_sync
    for update to authenticated
    using ((select auth.uid()) = user_id)
    with check ((select auth.uid()) = user_id);
