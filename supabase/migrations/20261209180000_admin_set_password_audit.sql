-- Allow admin-initiated password updates to be recorded in donut_admin.audit.

alter table donut_admin.audit
    drop constraint audit_action_check,
    drop constraint audit_outcome_check,
    add constraint audit_action_check
        check (action in ('resend_verification', 'reset_password', 'remove_account', 'set_password')),
    add constraint audit_outcome_check
        check (outcome in ('requested', 'sent', 'failed', 'removed', 'updated'));
