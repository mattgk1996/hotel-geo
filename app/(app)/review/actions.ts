"use server";

import { requireRole } from "@/lib/auth/session";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { UUID_RE } from "@/lib/form";
import { isValidGstin } from "@/lib/gstin";
import { cleanText, validateVoucherFields, type VoucherInput } from "@/lib/voucher-fields";
import { resyncSuspenseReturned, suspenseLinkFields, suspenseReturn, suspenseSummary } from "@/lib/suspense";
import { headRequired, isIsoDate, istToday, isVoucherType, parseAmount } from "@/lib/vouchers";

export type ReviewInput = Omit<VoucherInput, "departmentId" | "staffNote" | "updatedAt"> & {
  id: string;
  /** `updated_at` the reviewer's form was loaded from, so a version they haven't seen can't be approved. */
  updatedAt: string;
  vendorGstin: string;
  taxableValue: string;
  cgst: string;
  sgst: string;
  igst: string;
  accountsNote: string;
};

export type Decision = "approve" | "save" | "query" | "reject";
export type ReviewResult = { ok: boolean; message: string; stale?: boolean; updatedAt?: string };

const optMoney = (s: string) => (s.trim() === "" ? null : parseAmount(s));

/**
 * Admin review (approvals are owner-only for now). Saves any edits and applies the decision:
 * approve (submitted → approved), query (submitted → queried, note required),
 * reject (submitted/queried → rejected, reason required), or save edits only. Admin can also save edits to an
 * approved voucher: it stays approved, so it must stay complete, and a closed suspense voucher's cash returned follows.
 */
export async function reviewVoucher(input: ReviewInput, decision: Decision): Promise<ReviewResult> {
  const me = await requireRole("accounts", "admin");
  const supabase = await createSupabaseServerClient();
  if (!UUID_RE.test(input.id)) return { ok: false, message: "Voucher not found." };

  const { data: v } = await supabase
    .from("vouchers")
    .select("id, type, status, head_id, vendor_id, suspense_id")
    .eq("id", input.id)
    .maybeSingle();
  if (!v) return { ok: false, message: "Voucher not found." };

  const allowedFrom: Record<Decision, string[]> = {
    approve: ["submitted"],
    query: ["submitted"],
    reject: ["submitted", "queried"],
    save: me.role === "admin" ? ["submitted", "queried", "approved"] : ["submitted", "queried"],
  };
  if (!allowedFrom[decision].includes(v.status)) {
    return {
      ok: false,
      message: v.status === "approved" && decision === "save"
        ? "Only Admin can edit an approved voucher."
        : `A ${v.status} voucher can't be changed here.`,
    };
  }

  const note = cleanText(input.accountsNote, 1000);
  if (decision === "query" && !note) return { ok: false, message: "Write what you need from the staff member." };
  if (decision === "reject" && !note) return { ok: false, message: "Write the reason for rejecting." };

  const link = await suspenseLinkFields(supabase, me, v, input.suspenseId, input.type);
  if (!link.ok) return link;
  const wasApproved = v.status === "approved";
  const suspense = v.type === "suspense_voucher" ? await suspenseSummary(supabase, v.id) : null;
  if (suspense && input.type !== v.type && (suspense.linked.length > 0 || suspense.closedAt)) {
    return { ok: false, message: "This suspense voucher has been closed or has purchase vouchers against it, so its type can't change." };
  }
  const checked = await validateVoucherFields(
    supabase, input, wasApproved ? { headId: v.head_id, vendorId: v.vendor_id } : {},
  );
  if (!checked.ok) return checked;
  const complete = decision === "approve" || wasApproved;
  const toDo = wasApproved ? "" : " to approve";
  if (complete && !(Number(checked.fields.total_amount) > 0)) {
    return { ok: false, message: `Amount must be more than zero${toDo}.` };
  }
  if (complete && input.type === "staff_advance" && !checked.fields.vendor_name_raw) {
    return { ok: false, message: `Enter the staff member's name${toDo}.` };
  }
  if (complete && !checked.fields.head_id && isVoucherType(input.type) && headRequired(input.type)) {
    return { ok: false, message: `Pick a head${toDo}.` };
  }

  const gstin = cleanText(input.vendorGstin, 15)?.toUpperCase() ?? null;
  if (gstin && !isValidGstin(gstin)) return { ok: false, message: "That GSTIN doesn't look right (check the digits)." };
  const tax = {
    taxable_value: optMoney(input.taxableValue),
    cgst: optMoney(input.cgst),
    sgst: optMoney(input.sgst),
    igst: optMoney(input.igst),
  };
  if ([input.taxableValue, input.cgst, input.sgst, input.igst].some((s) => s.trim() && parseAmount(s) === null)) {
    return { ok: false, message: "Tax amounts must be numbers like 450 or 450.50." };
  }

  // Vendor picked from the master list; otherwise link one whose GSTIN or exact name matches.
  let vendorId = (checked.fields.vendor_id as string | null | undefined) ?? null;
  const vendorName = (checked.fields.vendor_name_raw as string | null) ?? "";
  if (input.type !== "staff_advance" && !vendorId && (vendorName || gstin)) {
    const { data: vendors } = await supabase.from("vendors").select("id, name, gstin").eq("active", true);
    const match = (vendors ?? []).find(
      (x) => (gstin && x.gstin === gstin) || (vendorName && x.name.toLowerCase() === vendorName.toLowerCase()),
    );
    vendorId = match?.id ?? null;
  }

  const status = { approve: "approved", query: "queried", reject: "rejected", save: v.status }[decision];
  const update = {
    ...checked.fields,
    ...link.fields,
    ...tax,
    vendor_gstin: gstin,
    vendor_id: vendorId,
    accounts_note: note,
    status,
    ...(suspense?.closedAt
      ? { suspense_returned: suspenseReturn(Number(checked.fields.total_amount), suspense.settled) }
      : {}),
    ...(decision === "save" ? {} : { reviewed_by: me.id, reviewed_at: new Date().toISOString() }),
  };

  const { data: saved, error } = await supabase
    .from("vouchers")
    .update(update)
    .eq("id", v.id)
    .eq("status", v.status)
    .eq("updated_at", input.updatedAt ?? new Date(0).toISOString())
    .select("updated_at, vendor_id"); // the database links a typed vendor name (migration 13)
  if (error) return { ok: false, message: `Couldn't save: ${error.message}` };
  if (!saved.length) {
    return { ok: false, stale: true, message: "This voucher was changed while you had it open. Reload to see the latest before deciding." };
  }

  const syncError = wasApproved && v.suspense_id ? await resyncSuspenseReturned(supabase, v.suspense_id) : null;

  // Remember head corrections so vendors learn a default head (3 corrections → default).
  const newHead = checked.fields.head_id as string | null;
  if (v.head_id && newHead && v.head_id !== newHead) {
    await supabase.from("head_corrections").insert({
      voucher_id: v.id, vendor_id: saved[0].vendor_id, from_head_id: v.head_id, to_head_id: newHead, corrected_by: me.id,
    });
  }

  if (syncError) {
    return {
      ok: false,
      message: `Saved, but the cash returned on its suspense voucher couldn't be updated (${syncError}). Save again to retry.`,
      updatedAt: saved[0].updated_at as string,
    };
  }

  const done = { approve: "Approved.", query: "Sent back with your query.", reject: "Rejected.", save: "Saved." }[decision];
  return { ok: true, message: done, updatedAt: saved[0].updated_at as string };
}

/** Admin only: void an approved voucher (soft). */
export async function voidVoucher(id: string, reason: string): Promise<ReviewResult> {
  const me = await requireRole("admin");
  const supabase = await createSupabaseServerClient();
  const why = cleanText(reason, 1000);
  if (!why) return { ok: false, message: "Write the reason for voiding." };
  if (!UUID_RE.test(id)) return { ok: false, message: "Voucher not found." };

  const { data, error } = await supabase
    .from("vouchers")
    .update({ status: "void", accounts_note: why, reviewed_by: me.id, reviewed_at: new Date().toISOString() })
    .eq("id", id)
    .eq("status", "approved")
    .select("id");
  if (error) return { ok: false, message: `Couldn't void: ${error.message}` };
  if (!data?.length) return { ok: false, message: "Only approved vouchers can be voided." };
  return { ok: true, message: "Voided." };
}

/**
 * Accounts/admin: close an approved suspense voucher once its bills are in. Whatever the approved
 * purchases don't cover is recorded as cash returned on `date` (IST; the
 * voucher's date up to today). Purchases still awaiting review must be done first.
 */
export async function closeSuspense(id: string, date: string, note: string): Promise<ReviewResult> {
  const me = await requireRole("accounts", "admin");
  const supabase = await createSupabaseServerClient();
  if (!UUID_RE.test(id)) return { ok: false, message: "Voucher not found." };
  const s = await suspenseSummary(supabase, id);
  if (!s) return { ok: false, message: "Suspense voucher not found." };
  if (s.closedAt) return { ok: false, message: "This suspense voucher is already closed." };
  if (s.status !== "approved") return { ok: false, message: "Approve the suspense voucher before closing it." };
  if (s.inProgress > 0) return { ok: false, message: "Some purchase vouchers against it are still in draft or review. Finish those first." };
  const today = istToday();
  if (!isIsoDate(date)) return { ok: false, message: "Enter the closing date." };
  if (date > today) return { ok: false, message: "The closing date can't be in the future." };
  if (date < s.date) return { ok: false, message: "The closing date can't be before the suspense voucher's date." };

  const returned = suspenseReturn(s.amount, s.settled);
  const { data, error } = await supabase
    .from("vouchers")
    .update({
      suspense_returned: returned,
      // An earlier day is stored as noon IST, so it reads as that day everywhere.
      suspense_closed_at: date === today ? new Date().toISOString() : new Date(`${date}T12:00:00+05:30`).toISOString(),
      suspense_closed_by: me.id,
      suspense_close_note: cleanText(note, 1000) || null,
    })
    .eq("id", id)
    .is("suspense_closed_at", null)
    .select("id");
  if (error) return { ok: false, message: `Couldn't close: ${error.message}` };
  if (!data?.length) return { ok: false, message: "This suspense voucher is already closed." };
  return { ok: true, message: "Closed." };
}
