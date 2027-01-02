-- Owner, 2 Jan 2027: the voucher form lists only the vendors of the chosen expense head. Idempotent.
-- A vendor belongs to the heads it has been used under on submitted/approved purchase vouchers, plus its default head.
-- Worked out from the vouchers, so correcting a voucher's head corrects the list. Older vouchers that only have a typed
-- name count for the vendor of that name. Security definer: FO can't read other people's vouchers; only ids come back.
create or replace function public.vendor_heads()
returns table (vendor_id uuid, head_ids uuid[])
language sql
stable
security definer
set search_path = ''
as $$
  with names as (
    select id, lower(btrim(regexp_replace(name, '\s+', ' ', 'g'))) as key from public.vendors
  ), used as (
    select v.vendor_id, v.head_id from public.vouchers v
     where v.type = 'purchase_bill' and v.status in ('submitted', 'approved') and v.vendor_id is not null
    union
    select n.id, v.head_id from public.vouchers v
      join names n on n.key = lower(btrim(regexp_replace(v.vendor_name_raw, '\s+', ' ', 'g')))
     where v.type = 'purchase_bill' and v.status in ('submitted', 'approved') and v.vendor_id is null
    union
    select id, default_head_id from public.vendors
  )
  select u.vendor_id, array_agg(u.head_id) from used u
   where u.head_id is not null and public.current_staff_id() is not null
   group by u.vendor_id;
$$;
revoke execute on function public.vendor_heads() from public, anon;
grant execute on function public.vendor_heads() to authenticated, service_role;
