import "server-only";
import type { createSupabaseServerClient } from "@/lib/supabase/server";
import { UUID_RE } from "@/lib/form";
import { SALARY_ADVANCE_HEAD, headDirectionFor, isIsoDate, isPaymentMode, isVoucherType, parseAmount } from "@/lib/vouchers";

type Supabase = Awaited<ReturnType<typeof createSupabaseServerClient>>;

/** Fields staff fill in on the capture form. */
export type VoucherInput = {
  id?: string;
  type: string;
  departmentId?: string;
  voucherDate: string;
  amount: string;
  headId: string;
  vendorName: string;
  /** Vendor from the master list ("" = not in list; vendorName is used instead). */
  vendorId: string;
  /** The suspense voucher this purchase settles (part of). "" = none; undefined leaves an existing link alone. */
  suspenseId?: string;
  invoiceNumber: string;
  paymentMode: string;
  chequeNumber: string;
  chequeDate: string;
  chequeBank: string;
  upiReference: string;
  staffNote: string;
  /** `updated_at` of the submitted voucher the form was loaded from; a save over a newer version is refused. */
  updatedAt?: string;
};

const NIL = "00000000-0000-0000-0000-000000000000";

export const cleanText = (s: string | undefined, max = 200) => {
  const t = (s ?? "").trim().slice(0, max);
  return t || null;
};

/**
 * Validates the shared voucher fields and returns the matching `vouchers` columns. `keep` is the head and vendor
 * the voucher already has: they stay allowed even if they have since been deactivated in the masters.
 */
export async function validateVoucherFields(
  supabase: Supabase,
  input: Omit<VoucherInput, "id" | "departmentId" | "staffNote" | "vendorId" | "updatedAt"> & { vendorId?: string },
  keep: { headId?: string | null; vendorId?: string | null } = {},
): Promise<{ ok: true; fields: Record<string, unknown> } | { ok: false; message: string }> {
  if (!isVoucherType(input.type)) return { ok: false, message: "Pick a voucher type." };
  if (!isIsoDate(input.voucherDate)) return { ok: false, message: "Enter a valid date." };
  const amount = input.amount.trim() === "" ? 0 : parseAmount(input.amount);
  if (amount === null) return { ok: false, message: "Amount must be a number like 1250 or 1250.50." };
  const paymentMode = input.paymentMode || null;
  if (paymentMode !== null && !isPaymentMode(paymentMode)) return { ok: false, message: "Pick a payment mode." };
  if (input.chequeDate && !isIsoDate(input.chequeDate)) return { ok: false, message: "Enter a valid cheque date." };

  const advance = input.type === "staff_advance"; // just a staff name: fixed head, no vendor or invoice
  let headId: string | null = null;
  if (advance) {
    const { data: head } = await supabase.from("expense_heads").select("id").eq("code", SALARY_ADVANCE_HEAD).maybeSingle();
    headId = head?.id ?? null;
  } else if (input.headId) {
    const { data: head } = await supabase
      .from("expense_heads")
      .select("id, direction, active")
      .eq("id", UUID_RE.test(input.headId) ? input.headId : NIL)
      .maybeSingle();
    if (!head || (!head.active && head.id !== keep.headId)) return { ok: false, message: "That expense head is not available." };
    if (head.direction !== headDirectionFor(input.type)) {
      return { ok: false, message: "That head doesn't fit this voucher type." };
    }
    headId = head.id;
  }

  // Vendor from the master list (expense vouchers). Its name is copied for display/search.
  let vendorId: string | null = null;
  let vendorName = cleanText(input.vendorName);
  if (!advance && input.vendorId && headDirectionFor(input.type) === "out") {
    const { data: vendor } = await supabase
      .from("vendors")
      .select("id, name, active")
      .eq("id", UUID_RE.test(input.vendorId) ? input.vendorId : NIL)
      .maybeSingle();
    if (!vendor || (!vendor.active && vendor.id !== keep.vendorId)) return { ok: false, message: "That vendor is not available." };
    vendorId = vendor.id;
    vendorName = vendor.name;
  }

  const cheque = paymentMode === "cheque";
  return {
    ok: true,
    fields: {
      type: input.type,
      voucher_date: input.voucherDate,
      total_amount: amount,
      head_id: headId,
      vendor_name_raw: vendorName,
      ...(input.vendorId !== undefined ? { vendor_id: vendorId } : {}),
      invoice_number: advance ? null : cleanText(input.invoiceNumber, 60),
      payment_mode: paymentMode,
      cheque_number: cheque ? cleanText(input.chequeNumber, 30) : null,
      cheque_date: cheque && input.chequeDate ? input.chequeDate : null,
      cheque_bank: cheque ? cleanText(input.chequeBank, 80) : null,
      upi_reference: paymentMode === "upi" ? cleanText(input.upiReference, 60) : null,
    },
  };
}
