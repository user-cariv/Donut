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

    update public.attendance_sync
    set revision = 3, payload = jsonb_build_object('subjects', jsonb_build_object(
        's1', jsonb_build_object('records', (
            select jsonb_object_agg(to_char(date '1900-01-01' + day, 'YYYY-MM-DD'), 'p')
            from generate_series(0, 69999) as dates(day)
        ))
    ))
    where user_id = auth.uid() and revision = 2;
    if not found or not exists (
        select from public.attendance_sync
        where user_id = auth.uid() and octet_length(payload::text) > 1048576
    ) then
        raise exception 'Attendance history over 1 MiB could not be saved';
    end if;

    begin
        update public.attendance_sync set payload = '{"subjects":[]}' where user_id = auth.uid();
        raise exception 'An invalid attendance payload was accepted';
    exception when check_violation then
        null;
    end;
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
