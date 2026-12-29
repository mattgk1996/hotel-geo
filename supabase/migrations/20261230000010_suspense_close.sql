-- Closing a suspense voucher (owner, Dec 2026): when bills come to less than the cash given, Accounts or
-- Admin closes it and records the unspent cash as returned. Idempotent (safe to re-run).
alter table public.vouchers
  add column if not exists suspense_returned numeric(12,2) check (suspense_returned is null or suspense_returned >= 0),
  add column if not exists suspense_closed_at timestamptz,
  add column if not exists suspense_closed_by uuid references public.staff (id),
  add column if not exists suspense_close_note text;

-- Only accounts/admin may close (or touch the close fields), and only on suspense vouchers.
create or replace function public.guard_suspense_close()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    return new;
  end if;
  if (tg_op = 'INSERT' and (new.suspense_closed_at is not null or new.suspense_returned is not null
                            or new.suspense_closed_by is not null or new.suspense_close_note is not null))
     or (tg_op = 'UPDATE' and (new.suspense_closed_at is distinct from old.suspense_closed_at
                            or new.suspense_returned is distinct from old.suspense_returned
                            or new.suspense_closed_by is distinct from old.suspense_closed_by
                            or new.suspense_close_note is distinct from old.suspense_close_note)) then
    if not public.is_accounts_or_admin() then
      raise exception 'only accounts or admin can close a suspense voucher' using errcode = '42501';
    end if;
    if new.suspense_closed_at is not null and new.type <> 'suspense_voucher' then
      raise exception 'only suspense vouchers can be closed' using errcode = '22023';
    end if;
  end if;
  return new;
end;
$$;

revoke execute on function public.guard_suspense_close() from public, anon, authenticated;

drop trigger if exists vouchers_guard_suspense_close on public.vouchers;
create trigger vouchers_guard_suspense_close
  before insert or update on public.vouchers
  for each row execute function public.guard_suspense_close();
