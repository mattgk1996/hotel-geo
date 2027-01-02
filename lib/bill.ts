import type { VoucherInput } from "@/lib/voucher-fields";

/** The form fields a photo of a bill can fill in. */
export type BillField =
  | "amount" | "voucherDate" | "headId" | "vendorId" | "vendorName" | "invoiceNumber" | "paymentMode" | "upiReference";
export type BillValues = Partial<Pick<VoucherInput, BillField>>;

/** What was read from the photos, already matched to our heads and vendors. */
export type BillReading = {
  values: BillValues;
  /** Fields that weren't clear in the photo. */
  unsure: BillField[];
  /** What was unclear, in a few words. */
  note: string;
};

/** A vendor's id and name only make sense together. */
const GROUPS: BillField[][] = [
  ["amount"], ["voucherDate"], ["headId"], ["vendorId", "vendorName"], ["invoiceNumber"], ["paymentMode"], ["upiReference"],
];

/**
 * Puts what was read into the form without touching anything the person entered: a field is filled only while it
 * still holds its starting value or the value filled in automatically before (`auto`). What an earlier reading
 * filled and this one didn't find goes back to its starting value, so a retake never keeps the old bill's details.
 */
export function applyBill<F extends BillValues>(form: F, initial: F, auto: BillValues, read: BillValues): { form: F; auto: BillValues } {
  const next = { ...form };
  const nextAuto: BillValues = {};
  for (const group of GROUPS) {
    const untouched =
      group.every((k) => (form[k] ?? "") === (initial[k] ?? "")) ||
      (group.some((k) => auto[k]) && group.every((k) => (form[k] ?? "") === (auto[k] ?? "")));
    if (!untouched) continue;
    const found = group.some((k) => read[k]);
    for (const k of group) {
      const value = found ? read[k] ?? "" : initial[k] ?? "";
      (next as BillValues)[k] = value;
      if (found) nextAuto[k] = value;
    }
  }
  return { form: next, auto: nextAuto };
}
