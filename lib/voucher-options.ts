import "server-only";
import type { CurrentStaff } from "@/lib/auth/session";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { VendorHeads } from "@/lib/vendor-heads";
import type { DeptOption, HeadOption, VendorOption } from "@/components/voucher-form";

/** Pick-lists for the capture form: active heads, vendors, departments (reviewers only). */
export async function loadVoucherOptions(staff: CurrentStaff) {
  const supabase = await createSupabaseServerClient();
  const [heads, depts, vendors, vendorHeads] = await Promise.all([
    supabase.from("expense_heads").select("id, code, name, group_name, direction").eq("active", true).eq("direction", "out")
      .order("sort_order").order("name").overrideTypes<HeadOption[], { merge: false }>(),
    staff.role === "staff"
      ? Promise.resolve({ data: null })
      : supabase.from("departments").select("id, name").eq("active", true)
          .order("name").overrideTypes<DeptOption[], { merge: false }>(),
    supabase.from("vendors").select("id, name, default_head_id").eq("active", true)
      .order("name").overrideTypes<VendorOption[], { merge: false }>(),
    supabase.rpc("vendor_heads"),
  ]);
  const headsOf = new Map(((vendorHeads.data ?? []) as VendorHeads[]).map((x) => [x.vendor_id, x.head_ids]));
  return { heads: heads.data ?? [], departments: depts.data ?? undefined, vendors: (vendors.data ?? []).map((v): VendorOption => ({ ...v, head_ids: headsOf.get(v.id) })) };
}
