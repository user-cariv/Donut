begin;

insert into auth.users (id, aud, role) values
    ('52c91836-369a-44d4-ba70-a25a5c510a01', 'authenticated', 'authenticated'),
    ('52c91836-369a-44d4-ba70-a25a5c510a02', 'authenticated', 'authenticated');

set local role authenticated;
set local "request.jwt.claim.sub" = '52c91836-369a-44d4-ba70-a25a5c510a01';

insert into public.attendance_sync (user_id, payload) values
    (auth.uid(), '{"subjects":{},"defaultTarget":75}');

do $$
begin
    update public.attendance_sync
    set revision = 2, payload = '{"subjects":{"s1":{"name":"Physics"}},"defaultTarget":75}'
    where user_id = auth.uid() and revision = 1;
    if not found then
        raise exception 'The owner could not save their attendance';
    end if;

    update public.attendance_sync set revision = 2
    where user_id = auth.uid() and revision = 1;
    if found then
        raise exception 'A stale revision replaced newer attendance';
    end if;
end $$;

set local "request.jwt.claim.sub" = '52c91836-369a-44d4-ba70-a25a5c510a02';

do $$
begin
    if exists (select from public.attendance_sync) then
        raise exception 'A different account could read attendance';
    end if;

    update public.attendance_sync set revision = 3
    where user_id = '52c91836-369a-44d4-ba70-a25a5c510a01';
    if found then
        raise exception 'A different account could update attendance';
    end if;

    begin
        insert into public.attendance_sync (user_id, payload) values
            ('52c91836-369a-44d4-ba70-a25a5c510a01', '{"subjects":{}}');
        raise exception 'A different account could insert attendance for the owner';
    exception when insufficient_privilege then
        null;
    end;
end $$;

reset role;
set local role anon;

do $$
begin
    if has_table_privilege(current_user, 'public.attendance_sync', 'SELECT, INSERT, UPDATE') then
        raise exception 'An anonymous user has access to attendance';
    end if;
end $$;

rollback;
