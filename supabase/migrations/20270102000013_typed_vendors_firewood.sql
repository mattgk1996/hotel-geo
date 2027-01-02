-- Owner, 2 Jan 2027: a vendor name typed on a purchase voucher joins the vendor master, and Utilities gets a
-- Firewood / Fire Pellet head. Idempotent.

-- When a purchase voucher is with Accounts (submitted or approved) and has a typed name but no vendor, link the
-- vendor of that name, adding it if there is none. Names match ignoring capitals and extra spaces. A name that only
-- matches a deactivated vendor is left unlinked, so switching a vendor off sticks. Drafts add nothing.
-- Security definer: FO can't write vendors directly.
create or replace function public.link_typed_vendor()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_name   text := btrim(regexp_replace(new.vendor_name_raw, '\s+', ' ', 'g'));
  v_vendor public.vendors;
begin
  if v_name = '' then
    return new;
  end if;

  -- Two vouchers submitted together with the same new name must not add it twice.
  perform pg_advisory_xact_lock(hashtext('vendor:' || lower(v_name)));

  select * into v_vendor from public.vendors
   where lower(btrim(regexp_replace(name, '\s+', ' ', 'g'))) = lower(v_name)
   order by active desc, created_at
   limit 1;
  if not found then
    insert into public.vendors (name) values (v_name) returning * into v_vendor;
  elsif not v_vendor.active then
    return new;
  end if;

  new.vendor_id := v_vendor.id;
  new.vendor_name_raw := v_vendor.name;
  return new;
end;
$$;
revoke execute on function public.link_typed_vendor() from public, anon, authenticated;

-- Runs after vouchers_guard (triggers fire in name order).
drop trigger if exists vouchers_link_vendor on public.vouchers;
create trigger vouchers_link_vendor
  before insert or update on public.vouchers
  for each row
  when (new.type = 'purchase_bill' and new.status in ('submitted', 'approved')
        and new.vendor_id is null and new.vendor_name_raw is not null)
  execute function public.link_typed_vendor();

insert into public.expense_heads (code, name, group_name, hints, direction, sort_order) values
  ('UT-WOOD', 'Firewood / Fire Pellet', 'Utilities', array['firewood','fire pellet','pellets','wood'], 'out', 165)
on conflict (code) do nothing;
