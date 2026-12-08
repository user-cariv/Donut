alter table public.attendance_sync
    drop constraint attendance_sync_payload_check,
    add constraint attendance_sync_payload_shape_check check (
        jsonb_typeof(payload) = 'object'
        and payload ? 'subjects'
        and jsonb_typeof(payload -> 'subjects') = 'object'
    );
