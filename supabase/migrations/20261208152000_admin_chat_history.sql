create table donut_admin.chat_history (
    id bigint generated always as identity primary key,
    user_id uuid not null references auth.users(id) on delete cascade,
    prompt text not null check (char_length(prompt) between 1 and 600),
    reply text not null check (char_length(reply) between 1 and 4000)
);
create index on donut_admin.chat_history (user_id, id desc);
alter table donut_admin.chat_history enable row level security;
revoke all on donut_admin.chat_history from public, anon, authenticated;

create function public.donut_admin_chat_history()
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
begin
    perform donut_admin.require_access();
    return (select coalesce(jsonb_agg(jsonb_build_object('prompt', h.prompt, 'reply', h.reply) order by h.id), '[]'::jsonb)
        from (select id, prompt, reply from donut_admin.chat_history where user_id = auth.uid() order by id desc limit 40) h);
end;
$$;

create function public.donut_admin_save_chat(p_prompt text, p_reply text)
returns void language plpgsql security definer set search_path = ''
as $$
begin
    perform donut_admin.require_access();
    perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text, 20261208));
    insert into donut_admin.chat_history (user_id, prompt, reply)
    values (auth.uid(), p_prompt, p_reply);
    delete from donut_admin.chat_history where user_id = auth.uid() and id < (
        select id from donut_admin.chat_history where user_id = auth.uid() order by id desc offset 39 limit 1
    );
end;
$$;

revoke all on function public.donut_admin_chat_history(), public.donut_admin_save_chat(text, text) from public, anon;
grant execute on function public.donut_admin_chat_history(), public.donut_admin_save_chat(text, text) to authenticated;
