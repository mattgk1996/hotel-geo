-- FO may correct the details of their own voucher after submitting, until it is approved (owner, 2 Jan 2027).
-- Every change is already written to audit_log. Photos still can't be added once submitted. Idempotent.
alter policy vouchers_update on public.vouchers
  using (
    (select public.is_accounts_or_admin())
    or (created_by = (select public.current_staff_id()) and status in ('draft', 'submitted', 'queried'))
  );

-- Same as migration 3, plus the submitted → submitted case.
create or replace function public.guard_voucher_write()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role public.staff_role;
begin
  if auth.uid() is null then
    return new;
  end if;

  v_role := public.current_staff_role();
  if v_role is null then
    raise exception 'not an active staff member' using errcode = '42501';
  end if;

  -- Voiding is admin-only, for every role (spec §2).
  if new.status = 'void' and (tg_op = 'INSERT' or old.status is distinct from 'void') and v_role <> 'admin' then
    raise exception 'only admin can void a voucher' using errcode = '42501';
  end if;

  if v_role in ('accounts', 'admin') then
    return new;
  end if;

  -- From here on: plain staff.
  if tg_op = 'INSERT' then
    if new.reviewed_by is not null or new.reviewed_at is not null or new.accounts_note is not null
       or new.flags <> '{}' or new.tally_status <> 'not_sent' or new.tally_voucher_id is not null
       or new.approval_required or new.approval_state is not null then
      raise exception 'staff cannot set review, flag, approval or Tally fields' using errcode = '42501';
    end if;
    return new;
  end if;

  if new.created_by     is distinct from old.created_by
     or new.voucher_no    is distinct from old.voucher_no
     or new.department_id is distinct from old.department_id
     or new.reviewed_by   is distinct from old.reviewed_by
     or new.reviewed_at   is distinct from old.reviewed_at
     or new.accounts_note is distinct from old.accounts_note
     or new.flags         is distinct from old.flags
     or new.approval_required is distinct from old.approval_required
     or new.approval_state    is distinct from old.approval_state
     or new.tally_status      is distinct from old.tally_status
     or new.tally_voucher_id  is distinct from old.tally_voucher_id
     or new.tally_error       is distinct from old.tally_error then
    raise exception 'staff cannot change that field' using errcode = '42501';
  end if;

  -- Allowed staff transitions: draft → draft/submitted, queried → queried/submitted, submitted stays submitted.
  if not ((old.status = 'draft'   and new.status in ('draft', 'submitted'))
       or (old.status = 'queried' and new.status in ('queried', 'submitted'))
       or (old.status = 'submitted' and new.status = 'submitted')) then
    raise exception 'staff cannot move a voucher from % to %', old.status, new.status using errcode = '42501';
  end if;

  return new;
end;
$$;
