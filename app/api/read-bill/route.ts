import type { NextRequest } from "next/server";
import { getCurrentStaff } from "@/lib/auth/session";
import { billReadingOn, extractBill } from "@/lib/extract";
import type { BillField, BillReading, BillValues } from "@/lib/bill";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { VendorHeads } from "@/lib/vendor-heads";
import { MAX_PAGES, SALARY_ADVANCE_HEAD, istToday, isIsoDate } from "@/lib/vouchers";

const MAX_PAGE_BYTES = 1_500_000;
const DAY = 86_400_000;
const FORM_FIELD: Record<string, BillField> = {
  date: "voucherDate", vendor_name: "vendorName", invoice_number: "invoiceNumber", total_amount: "amount",
  payment_mode: "paymentMode", upi_reference: "upiReference", head_code: "headId",
};

const fail = (status: number, message: string) => Response.json({ message }, { status });
const same = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();

/**
 * Reads the photos of a purchase bill (FormData: `page` × 1–4, JPEG) into form values. Saves nothing: staff check
 * the fields and submit. A route, not a Server Action, because actions queue and a slow reading would hold up Save.
 */
export async function POST(request: NextRequest) {
  const staff = await getCurrentStaff();
  if (!staff) return fail(401, "Log in again to read the photo.");
  if (!billReadingOn()) return fail(503, "Bill reading isn't set up yet.");

  const form = await request.formData().catch(() => null);
  const files = form?.getAll("page") ?? [];
  const valid = files.every((f): f is File => f instanceof File && f.type === "image/jpeg" && f.size <= MAX_PAGE_BYTES);
  if (!files.length || files.length > MAX_PAGES || !valid) return fail(400, "Those photos can't be read.");

  const supabase = await createSupabaseServerClient();
  const [pages, heads, vendors, vendorHeads] = await Promise.all([
    Promise.all((files as File[]).map(async (f) => Buffer.from(await f.arrayBuffer()).toString("base64"))),
    supabase.from("expense_heads").select("id, code, name, hints").eq("active", true).eq("direction", "out")
      .neq("code", SALARY_ADVANCE_HEAD).order("sort_order"),
    supabase.from("vendors").select("id, name, default_head_id").eq("active", true).order("name"),
    supabase.rpc("vendor_heads"),
  ]);
  const headRows = heads.data ?? [];
  const vendorRows = vendors.data ?? [];

  const today = istToday();
  const bill = await extractBill({ pages, today, heads: headRows, vendors: vendorRows.map((v) => v.name) });
  if (!bill) return fail(502, "Couldn't read the photo. Fill in the details yourself, or try again.");

  const unsure = new Set<BillField>(bill.unsure.map((k) => FORM_FIELD[k]));
  const values: BillValues = {};

  if (bill.total_amount && bill.total_amount > 0 && bill.total_amount < 1e10) {
    values.amount = String(Math.round(bill.total_amount * 100) / 100);
  }
  if (bill.date && isIsoDate(bill.date) && bill.date <= today) {
    values.voucherDate = bill.date;
    if (Date.parse(today) - Date.parse(bill.date) > 30 * DAY) unsure.add("voucherDate"); // old bill or misread
  }
  if (bill.invoice_number) values.invoiceNumber = bill.invoice_number.trim().slice(0, 60);
  if (bill.payment_mode) values.paymentMode = bill.payment_mode;
  if (bill.payment_mode === "upi" && bill.upi_reference) values.upiReference = bill.upi_reference.trim().slice(0, 60);

  const names = [bill.known_vendor, bill.vendor_name].filter((n) => n !== null).map(same);
  const vendor = vendorRows.find((v) => names.includes(same(v.name)));
  if (vendor) {
    values.vendorId = vendor.id;
    values.vendorName = vendor.name;
  } else if (bill.vendor_name && !unsure.has("vendorName")) {
    // A typed name joins the vendor master on submit, so one that is hard to read is left for staff to type.
    values.vendorName = bill.vendor_name.trim().slice(0, 200);
  }

  // Head (spec §5): what this vendor is known for, then what the model thinks fits the items.
  const used = ((vendorHeads.data ?? []) as VendorHeads[]).find((x) => x.vendor_id === vendor?.id)?.head_ids ?? [];
  const usual = headRows.find((h) => h.id === (vendor?.default_head_id ?? (used.length === 1 ? used[0] : null)));
  const head = usual ?? headRows.find((h) => h.code === bill.head_code);
  if (head) values.headId = head.id;
  if (usual) unsure.delete("headId");

  const reading: BillReading = { values, unsure: [...unsure], note: bill.note.trim().slice(0, 200) };
  return Response.json(reading);
}
