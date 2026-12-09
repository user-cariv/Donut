alter table donut_admin.audit
    drop constraint audit_action_check,
    drop constraint audit_outcome_check,
    add constraint audit_action_check
        check (action in ('resend_verification', 'reset_password', 'remove_account')),
    add constraint audit_outcome_check
        check (outcome in ('requested', 'sent', 'failed', 'removed'));

create function public.donut_admin_remove_account(p_target uuid, p_confirm_email text)
returns void language plpgsql security definer set search_path = ''
as $$
declare
    target_email text;
begin
    perform donut_admin.require_access();

    -- Serialize with the initial admin claim before checking protected accounts.
    perform 1 from donut_admin.bootstrap where singleton for update;
    select email into target_email from auth.users where id = p_target for update;

    if p_target = auth.uid()
        or exists (select from donut_admin.members where user_id = p_target)
        or exists (select from donut_admin.bootstrap where singleton
            and (invited_user_id = p_target or lower(email) = lower(target_email)))
    then
        raise exception 'This admin account is protected.' using errcode = '42501';
    end if;

    if target_email is null or lower(target_email) is distinct from lower(btrim(p_confirm_email)) then
        raise sqlstate 'PT409' using message = 'Refresh the directory and confirm the current email address.';
    end if;

    delete from auth.users where id = p_target;
    insert into donut_admin.audit (actor_id, target_id, action, outcome)
    values (auth.uid(), p_target, 'remove_account', 'removed');
end;
$$;

revoke all on function public.donut_admin_remove_account(uuid, text) from public, anon;
grant execute on function public.donut_admin_remove_account(uuid, text) to authenticated;

create or replace function public.donut_admin_audit()
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
begin
    perform donut_admin.require_access();
    return (
        with recent as (
            select a.happened_at as timestamp, a.action, a.outcome, coalesce(actor.email, '') as actor,
                coalesce(target.email, a.target_id::text, '') as account
            from donut_admin.audit a
            left join auth.users actor on actor.id = a.actor_id
            left join auth.users target on target.id = a.target_id
            order by a.id desc limit 100
        )
        select coalesce(jsonb_agg(to_jsonb(recent) order by recent.timestamp desc), '[]'::jsonb) from recent
    );
end;
$$;
