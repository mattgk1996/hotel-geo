"use server";

import { requireRole } from "@/lib/auth/session";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { UUID_RE } from "@/lib/form";
import { isValidGstin } from "@/lib/gstin";
import { cleanText, validateVoucherFields, type VoucherInput } from "@/lib/voucher-fields";
import { suspenseSummary } from "@/lib/suspense";
import { storePage } from "@/lib/store-page";
import { MAX_PAGES, headRequired, isIsoDate, isPaymentMode, isVoucherType, istToday, parseAmount } from "@/lib/vouchers";

export type ReviewInput = Omit<VoucherInput, "departmentId" | "staffNote" | "suspenseId"> & {
  id: string;
  vendorGstin: string;
  taxableValue: string;
  cgst: string;
  sgst: string;
  igst: string;
  accountsNote: string;
};

export type Decision = "approve" | "save" | "query" | "reject";
export type ReviewResult = { ok: boolean; message: string };

const optMoney = (s: string) => (s.trim() === "" ? null : parseAmount(s));

/**
 * Admin review (approvals are owner-only for now). Saves any edits and applies the decision:
 * approve (submitted → approved), query (submitted → queried, note required),
 * reject (submitted/queried → rejected, reason required), or save edits only.
 */
export async function reviewVoucher(input: ReviewInput, decision: Decision): Promise<ReviewResult> {
  const me = await requireRole("accounts", "admin");
  const supabase = await createSupabaseServerClient();
  if (!UUID_RE.test(input.id)) return { ok: false, message: "Voucher not found." };

  const { data: v } = await supabase
    .from("vouchers")
    .select("id, type, status, head_id, department_id, suspense_id")
    .eq("id", input.id)
    .maybeSingle();
  if (!v) return { ok: false, message: "Voucher not found." };

  const allowedFrom: Record<Decision, string[]> = {
    approve: ["submitted"],
    query: ["submitted"],
    reject: ["submitted", "queried"],
    save: ["submitted", "queried"],
  };
  if (!allowedFrom[decision].includes(v.status)) {
    return { ok: false, message: `A ${v.status} voucher can't be changed here.` };
  }

  const note = cleanText(input.accountsNote, 1000);
  if (decision === "query" && !note) return { ok: false, message: "Write what you need from the staff member." };
  if (decision === "reject" && !note) return { ok: false, message: "Write the reason for rejecting." };

  if (input.type !== v.type && [input.type, v.type].includes("staff_advance")) {
    return { ok: false, message: "A salary advance can't be changed to or from another type." };
  }
  if (v.suspense_id && input.type !== "purchase_bill") {
    return { ok: false, message: "A voucher settling a suspense voucher must stay a purchase voucher." };
  }
  const checked = await validateVoucherFields(supabase, input);
  if (!checked.ok) return checked;
  if (decision === "approve" && !(Number(checked.fields.total_amount) > 0)) {
    return { ok: false, message: "Amount must be more than zero to approve." };
  }
  if (decision === "approve" && input.type === "staff_advance" && !checked.fields.vendor_name_raw) {
    return { ok: false, message: "Enter the staff member's name to approve." };
  }
  if (decision === "approve" && !checked.fields.head_id && isVoucherType(input.type) && headRequired(input.type)) {
    return { ok: false, message: "Pick a head to approve." };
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
    ...tax,
    vendor_gstin: gstin,
    vendor_id: vendorId,
    accounts_note: note,
    status,
    ...(decision === "save" ? {} : { reviewed_by: me.id, reviewed_at: new Date().toISOString() }),
  };

  const { error } = await supabase.from("vouchers").update(update).eq("id", v.id);
  if (error) return { ok: false, message: `Couldn't save: ${error.message}` };

  // Remember head corrections so vendors learn a default head (3 corrections → default).
  const newHead = checked.fields.head_id as string | null;
  if (v.head_id && newHead && v.head_id !== newHead) {
    await supabase.from("head_corrections").insert({
      voucher_id: v.id, vendor_id: vendorId, from_head_id: v.head_id, to_head_id: newHead, corrected_by: me.id,
    });
  }

  const done = { approve: "Approved.", query: "Sent back with your query.", reject: "Rejected.", save: "Saved." }[decision];
  return { ok: true, message: done };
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
 * purchases don't cover is recorded as cash returned. Purchases still awaiting review must be done first.
 */
export async function closeSuspense(id: string, note: string): Promise<ReviewResult> {
  const me = await requireRole("accounts", "admin");
  const supabase = await createSupabaseServerClient();
  if (!UUID_RE.test(id)) return { ok: false, message: "Voucher not found." };
  const s = await suspenseSummary(supabase, id);
  if (!s) return { ok: false, message: "Suspense voucher not found." };
  if (s.closedAt) return { ok: false, message: "This suspense voucher is already closed." };
  if (s.status !== "approved") return { ok: false, message: "Approve the suspense voucher before closing it." };
  if (s.inProgress > 0) return { ok: false, message: "Some purchase vouchers against it are still in draft or review. Finish those first." };

  const returned = Math.max(0, Math.round((s.amount - s.settled) * 100) / 100);
  const { data, error } = await supabase
    .from("vouchers")
    .update({
      suspense_returned: returned,
      suspense_closed_at: new Date().toISOString(),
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

/** An approved salary advance that hasn't been paid yet. */
async function unpaidAdvance(supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>, id: string) {
  if (!UUID_RE.test(id)) return null;
  const { data } = await supabase.from("vouchers").select("id, request_date")
    .eq("id", id).eq("type", "staff_advance").eq("status", "approved").is("advance_paid_on", null).maybeSingle();
  return data as { id: string; request_date: string | null } | null;
}

/** Accounts/admin: one photo of the signed payment voucher (pages 5–8) for an approved advance. */
export async function uploadAdvancePage(formData: FormData): Promise<ReviewResult> {
  await requireRole("accounts", "admin");
  const supabase = await createSupabaseServerClient();
  const pageNo = Number(formData.get("pageNo"));
  if (!Number.isInteger(pageNo) || pageNo <= MAX_PAGES || pageNo > 2 * MAX_PAGES) return { ok: false, message: "Too many pages." };
  const v = await unpaidAdvance(supabase, String(formData.get("voucherId") ?? ""));
  if (!v) return { ok: false, message: "This advance isn't waiting for payment." };
  const r = await storePage(supabase, v.id, pageNo, formData);
  return r.ok ? { ok: true, message: "Uploaded." } : r;
}

/**
 * Accounts/admin: marks an approved advance paid. voucher_date moves to the paid date, so the dashboard and
 * export count it on the day the money left; request_date keeps the original date.
 */
export async function payAdvance(input: {
  id: string; paidOn: string; paymentMode: string; upiReference: string; chequeNumber: string; chequeDate: string; chequeBank: string;
}): Promise<ReviewResult> {
  const me = await requireRole("accounts", "admin");
  const supabase = await createSupabaseServerClient();
  const v = await unpaidAdvance(supabase, input.id);
  if (!v) return { ok: false, message: "This advance isn't waiting for payment." };
  if (!isIsoDate(input.paidOn)) return { ok: false, message: "Enter the date it was paid." };
  if (input.paidOn > istToday()) return { ok: false, message: "The paid date can't be in the future." };
  if (v.request_date && input.paidOn < v.request_date) return { ok: false, message: "The paid date can't be before the request date." };
  if (!isPaymentMode(input.paymentMode) || input.paymentMode === "vendor_credit") return { ok: false, message: "Pick a payment mode." };
  if (input.chequeDate && !isIsoDate(input.chequeDate)) return { ok: false, message: "Enter a valid cheque date." };

  const { count } = await supabase.from("voucher_images").select("id", { count: "exact", head: true })
    .eq("voucher_id", v.id).gt("page_no", MAX_PAGES);
  if (!count) return { ok: false, message: "Add a photo of the signed voucher first." };

  const cheque = input.paymentMode === "cheque";
  const { data, error } = await supabase
    .from("vouchers")
    .update({
      voucher_date: input.paidOn,
      advance_paid_on: input.paidOn,
      advance_paid_by: me.id,
      payment_mode: input.paymentMode,
      upi_reference: input.paymentMode === "upi" ? cleanText(input.upiReference, 60) : null,
      cheque_number: cheque ? cleanText(input.chequeNumber, 30) : null,
      cheque_date: cheque && input.chequeDate ? input.chequeDate : null,
      cheque_bank: cheque ? cleanText(input.chequeBank, 80) : null,
    })
    .eq("id", v.id)
    .is("advance_paid_on", null)
    .select("id");
  if (error) return { ok: false, message: `Couldn't save the payment: ${error.message}` };
  if (!data?.length) return { ok: false, message: "This advance is already paid." };
  return { ok: true, message: "Paid." };
}
