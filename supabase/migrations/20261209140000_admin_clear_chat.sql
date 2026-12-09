create or replace function public.donut_admin_clear_chat()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
    perform donut_admin.require_access();
    delete from donut_admin.chat_history where user_id = auth.uid();
end;
$$;

revoke all on function public.donut_admin_clear_chat() from public, anon;
grant execute on function public.donut_admin_clear_chat() to authenticated;
