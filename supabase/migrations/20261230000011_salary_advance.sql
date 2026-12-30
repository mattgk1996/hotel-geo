-- Salary advances (owner, Dec 2026): request (with letter) → approval → paid, with a photo of the signed
-- voucher. The money counts as expense and cash outflow only from the paid date.
-- Uses the existing 'staff_advance' voucher type. Idempotent (safe to re-run).
alter table public.vouchers
  add column if not exists request_date date,
  add column if not exists advance_paid_on date,
  add column if not exists advance_paid_by uuid references public.staff (id);

-- Pages 1–4 are the voucher's own photos (the request letter); 5–8 are the signed payment voucher.
alter table public.voucher_images drop constraint if exists voucher_images_page_no_check;
alter table public.voucher_images add constraint voucher_images_page_no_check check (page_no between 1 and 8);

insert into public.expense_heads (code, name, group_name, hints, direction, sort_order)
values ('STF-ADV', 'Salary advance', 'Staff', array['advance','salary advance'], 'out', 235)
on conflict (code) do nothing;

-- Only accounts/admin record the payment, once, on an approved advance that has its signed voucher photo.
create or replace function public.guard_advance_payment()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.advance_paid_on is not null or new.advance_paid_by is not null then
      raise exception 'an advance is paid only after approval' using errcode = '22023';
    end if;
    return new;
  end if;
  if new.advance_paid_on is distinct from old.advance_paid_on
     or new.advance_paid_by is distinct from old.advance_paid_by then
    if not public.is_accounts_or_admin() then
      raise exception 'only accounts or admin can record an advance payment' using errcode = '42501';
    end if;
    if old.type <> 'staff_advance' or new.type <> 'staff_advance'
       or old.status <> 'approved' or new.status <> 'approved'
       or old.advance_paid_on is not null
       or new.advance_paid_on is null or new.advance_paid_by is null then
      raise exception 'only an approved, unpaid salary advance can be marked paid' using errcode = '22023';
    end if;
    if not exists (select 1 from public.voucher_images i where i.voucher_id = new.id and i.page_no > 4) then
      raise exception 'upload the signed voucher before marking the advance paid' using errcode = '22023';
    end if;
  end if;
  return new;
end;
$$;

revoke execute on function public.guard_advance_payment() from public, anon, authenticated;

drop trigger if exists vouchers_guard_advance_payment on public.vouchers;
create trigger vouchers_guard_advance_payment
  before insert or update on public.vouchers
  for each row execute function public.guard_advance_payment();
