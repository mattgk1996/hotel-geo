import "server-only";
import type { createSupabaseServerClient } from "@/lib/supabase/server";

type Supabase = Awaited<ReturnType<typeof createSupabaseServerClient>>;

export type LinkedPurchase = { id: string; voucher_no: string; status: string; total_amount: string; vendor_name_raw: string | null };

/**
 * A suspense voucher and the purchase vouchers settling it. `settled` counts approved purchases;
 * `inProgress` counts drafts and those awaiting review. Rejected/void purchases don't count.
 */
export async function suspenseSummary(supabase: Supabase, id: string) {
  const [{ data: sv }, { data: linked }] = await Promise.all([
    supabase.from("vouchers").select("id, voucher_no, type, status, total_amount, created_by, suspense_returned, suspense_closed_at, suspense_close_note").eq("id", id).maybeSingle(),
    supabase.from("vouchers").select("id, voucher_no, status, total_amount, vendor_name_raw")
      .eq("suspense_id", id).order("created_at").overrideTypes<LinkedPurchase[], { merge: false }>(),
  ]);
  if (!sv || sv.type !== "suspense_voucher") return null;
  const rows = linked ?? [];
  const total = (st: string[]) => rows.filter((r) => st.includes(r.status)).reduce((a, r) => a + Number(r.total_amount), 0);
  return {
    id: sv.id as string,
    voucherNo: sv.voucher_no as string,
    status: sv.status as string,
    createdBy: sv.created_by as string,
    amount: Number(sv.total_amount),
    settled: total(["approved"]),
    inProgress: total(["draft", "submitted", "queried"]),
    closedAt: (sv.suspense_closed_at as string | null) ?? null,
    returned: Number(sv.suspense_returned ?? 0),
    closeNote: (sv.suspense_close_note as string | null) ?? null,
    linked: rows,
  };
}

/** Cash that should have come back on a suspense voucher: what was given minus the approved bills, never below zero. */
export const suspenseReturn = (given: number, settled: number) => Math.max(0, Math.round((given - settled) * 100) / 100);

/**
 * After an approved bill is corrected: if its suspense voucher is already closed, brings the recorded cash returned
 * back in line with the bills. Returns an error message, or null when all is well.
 */
export async function resyncSuspenseReturned(supabase: Supabase, suspenseId: string): Promise<string | null> {
  const s = await suspenseSummary(supabase, suspenseId);
  if (!s) return "suspense voucher not found";
  const returned = suspenseReturn(s.amount, s.settled);
  if (!s.closedAt || returned === s.returned) return null;
  const { data, error } = await supabase
    .from("vouchers").update({ suspense_returned: returned }).eq("id", suspenseId).select("id");
  return error?.message ?? (data?.length ? null : "no permission");
}

/**
 * Suspense vouchers a new purchase can be tagged to: submitted or approved, with money still unbilled
 * (amount minus purchases already linked that aren't rejected/void). RLS limits FO to their own.
 */
export async function openSuspenses(supabase: Supabase, mineOnly: boolean, staffId: string) {
  let q = supabase.from("vouchers").select("id, voucher_no, total_amount, vendor_name_raw, voucher_date")
    .eq("type", "suspense_voucher").in("status", ["submitted", "approved"]).is("suspense_closed_at", null)
    .order("voucher_date", { ascending: false }).limit(200);
  if (mineOnly) q = q.eq("created_by", staffId);
  const { data: sv } = await q;
  if (!sv?.length) return [];
  const { data: linked } = await supabase.from("vouchers").select("suspense_id, total_amount")
    .in("suspense_id", sv.map((s) => s.id)).in("status", ["draft", "submitted", "queried", "approved"]);
  const used = new Map<string, number>();
  for (const l of linked ?? []) used.set(l.suspense_id as string, (used.get(l.suspense_id as string) ?? 0) + Number(l.total_amount));
  return sv
    .map((s) => ({ id: s.id as string, voucherNo: s.voucher_no as string, amount: Number(s.total_amount),
      settled: used.get(s.id as string) ?? 0, party: (s.vendor_name_raw as string | null) ?? undefined }))
    .filter((s) => s.amount - s.settled > 0);
}
