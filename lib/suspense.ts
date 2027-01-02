import "server-only";
import { canReview } from "@/lib/auth/roles";
import type { CurrentStaff } from "@/lib/auth/session";
import type { createSupabaseServerClient } from "@/lib/supabase/server";
import { UUID_RE } from "@/lib/form";
import { fetchAll } from "@/lib/supabase/fetch-all";

type Supabase = Awaited<ReturnType<typeof createSupabaseServerClient>>;

export type LinkedPurchase = { id: string; voucher_no: string; status: string; total_amount: string; vendor_name_raw: string | null };

/**
 * A suspense voucher and the purchase vouchers settling it. `settled` counts approved purchases;
 * `inProgress` counts drafts and those awaiting review. Rejected/void purchases don't count.
 */
export async function suspenseSummary(supabase: Supabase, id: string) {
  const [{ data: sv }, { data: linked }] = await Promise.all([
    supabase.from("vouchers").select("id, voucher_no, type, status, voucher_date, total_amount, created_by, suspense_returned, suspense_closed_at, suspense_close_note").eq("id", id).maybeSingle(),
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
    date: sv.voucher_date as string,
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
 * When editing a voucher, pass its id so its own amount isn't counted.
 */
export async function openSuspenses(supabase: Supabase, mineOnly: boolean, staffId: string, editingId?: string) {
  let q = supabase.from("vouchers").select("id, voucher_no, total_amount, vendor_name_raw, voucher_date")
    .eq("type", "suspense_voucher").in("status", ["submitted", "approved"]).is("suspense_closed_at", null)
    .order("voucher_date", { ascending: false }).limit(200);
  if (mineOnly) q = q.eq("created_by", staffId);
  const { data: sv } = await q;
  if (!sv?.length) return [];
  const { data: linked } = await supabase.from("vouchers").select("id, suspense_id, total_amount")
    .in("suspense_id", sv.map((s) => s.id)).in("status", ["draft", "submitted", "queried", "approved"]);
  const used = new Map<string, number>();
  for (const l of linked ?? []) if (l.id !== editingId) used.set(l.suspense_id as string, (used.get(l.suspense_id as string) ?? 0) + Number(l.total_amount));
  return sv
    .map((s) => ({ id: s.id as string, voucherNo: s.voucher_no as string, amount: Number(s.total_amount),
      settled: used.get(s.id as string) ?? 0, party: (s.vendor_name_raw as string | null) ?? undefined }))
    .filter((s) => s.id !== editingId && s.amount - s.settled > 0);
}

/**
 * Suspense vouchers still to be closed, oldest first, with `left` = cash not yet covered by approved bills (as on the
 * dashboard). Includes fully billed ones, which still need closing. `columns` must include id and total_amount.
 */
export async function unclosedSuspenses<T extends { id: string; total_amount: string }>(
  supabase: Supabase, columns: string, createdBy?: string,
): Promise<(T & { left: number })[]> {
  let q = supabase.from("vouchers").select(columns)
    .eq("type", "suspense_voucher").in("status", ["submitted", "approved"]).is("suspense_closed_at", null)
    .order("voucher_date", { ascending: true }).order("created_at", { ascending: true }).limit(200);
  if (createdBy) q = q.eq("created_by", createdBy);
  const { data } = await q.overrideTypes<T[], { merge: false }>();
  const rows = (data ?? []) as T[];
  if (!rows.length) return [];
  const bills = await fetchAll<{ suspense_id: string; total_amount: string }>((a, b) => supabase.from("vouchers")
    .select("suspense_id, total_amount").in("suspense_id", rows.map((r) => r.id)).eq("status", "approved").order("id").range(a, b));
  const billed = new Map<string, number>();
  for (const x of bills) billed.set(x.suspense_id, (billed.get(x.suspense_id) ?? 0) + Number(x.total_amount));
  return rows.map((r) => ({ ...r, left: suspenseReturn(Number(r.total_amount), billed.get(r.id) ?? 0) }));
}

/**
 * Choices for changing the suspense voucher of an existing purchase. The current one is always listed.
 * Null = the link can't be changed: that suspense voucher is closed, or the caller can't see it.
 */
export async function suspenseChoices(supabase: Supabase, staff: CurrentStaff, voucher: { id: string; suspense_id: string | null }) {
  const [open, current] = await Promise.all([
    openSuspenses(supabase, !canReview(staff.role), staff.id, voucher.id),
    voucher.suspense_id ? suspenseSummary(supabase, voucher.suspense_id) : null,
  ]);
  if (!voucher.suspense_id) return open;
  if (!current || current.closedAt) return null;
  if (open.some((s) => s.id === current.id)) return open;
  const settled = current.linked
    .filter((l) => l.id !== voucher.id && !["rejected", "void"].includes(l.status))
    .reduce((a, l) => a + Number(l.total_amount), 0);
  return [{ id: current.id, voucherNo: current.voucherNo, amount: current.amount, settled, party: undefined }, ...open];
}

/** A suspense voucher the caller may settle: their own (or any, for accounts/admin), submitted or approved, not closed. */
export async function settleableSuspense(supabase: Supabase, staff: CurrentStaff, id: string) {
  if (!UUID_RE.test(id)) return null;
  const { data } = await supabase
    .from("vouchers")
    .select("id, type, status, created_by, department_id, suspense_closed_at")
    .eq("id", id)
    .maybeSingle();
  if (!data || data.type !== "suspense_voucher" || data.suspense_closed_at || !["submitted", "approved"].includes(data.status)) return null;
  if (data.created_by !== staff.id && !canReview(staff.role)) return null;
  return { id: data.id as string, department_id: data.department_id as string };
}

/**
 * Checks a change to which suspense voucher an existing purchase settles and returns the columns to save.
 * `requested`: undefined = leave as is, "" = none. As on creation, the purchase takes the suspense voucher's
 * department (FO can't change departments, so theirs stays).
 */
export async function suspenseLinkFields(
  supabase: Supabase, staff: CurrentStaff, voucher: { id: string; suspense_id: string | null }, requested: string | undefined, type: string,
): Promise<{ ok: true; fields: Record<string, unknown> } | { ok: false; message: string }> {
  const wanted = requested === undefined ? voucher.suspense_id : requested || null;
  if (wanted && type !== "purchase_bill") {
    return { ok: false, message: "A voucher settling a suspense voucher must stay a purchase voucher." };
  }
  if (wanted === voucher.suspense_id) return { ok: true, fields: {} };
  if (voucher.suspense_id) {
    const current = await suspenseSummary(supabase, voucher.suspense_id);
    if (!current || current.closedAt) {
      return { ok: false, message: "This voucher's suspense voucher is closed, so the link can't be changed." };
    }
  }
  if (!wanted) return { ok: true, fields: { suspense_id: null } };
  const target = wanted === voucher.id ? null : await settleableSuspense(supabase, staff, wanted);
  if (!target) return { ok: false, message: "That suspense voucher can't be settled (it must be submitted or approved, and not closed)." };
  return { ok: true, fields: { suspense_id: target.id, ...(canReview(staff.role) ? { department_id: target.department_id } : {}) } };
}
