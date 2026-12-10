-- Restore service_role table privileges for Web Push reminder dispatch and expose
-- service_role-only deduplication RPCs backed by private.attendance_push_deliveries.

grant select, insert, update, delete on public.attendance_push_subscriptions to service_role;
grant select on public.attendance_sync to service_role;

create or replace function public.purge_attendance_push_deliveries(p_cutoff timestamptz)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
    delete from private.attendance_push_deliveries
    where sent_at < p_cutoff;
end;
$$;

create or replace function public.claim_attendance_push_delivery(
    p_user_id uuid,
    p_delivery_key text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_inserted integer := 0;
begin
    insert into private.attendance_push_deliveries (user_id, delivery_key)
    values (p_user_id, p_delivery_key)
    on conflict (user_id, delivery_key) do nothing;

    get diagnostics v_inserted = row_count;
    return v_inserted > 0;
end;
$$;

revoke all on function public.purge_attendance_push_deliveries(timestamptz) from public, anon, authenticated;
grant execute on function public.purge_attendance_push_deliveries(timestamptz) to service_role;

revoke all on function public.claim_attendance_push_delivery(uuid, text) from public, anon, authenticated;
grant execute on function public.claim_attendance_push_delivery(uuid, text) to service_role;
