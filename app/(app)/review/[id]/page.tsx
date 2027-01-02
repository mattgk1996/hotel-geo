import Link from "next/link";
import { notFound } from "next/navigation";
import { requireRole } from "@/lib/auth/session";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { UUID_RE } from "@/lib/form";
import { formatINR } from "@/lib/money";
import { signedPhotoUrls } from "@/lib/voucher-photos";
import { suspenseChoices } from "@/lib/suspense";
import { loadVoucherOptions } from "@/lib/voucher-options";
import { TypeChip } from "@/components/voucher-type";
import { type VoucherType } from "@/lib/vouchers";
import { StatusChip } from "@/components/voucher-list";
import { EditTrailLink, VoucherHistory } from "@/components/voucher-history";
import { SettlesLink, SuspensePanel } from "@/components/suspense-panel";
import type { HeadOption, VendorOption } from "@/components/voucher-form";
import { ReviewForm } from "./review-form";

type V = {
  id: string; voucher_no: string; type: VoucherType; status: string; department_id: string; voucher_date: string;
  total_amount: string; head_id: string | null; vendor_name_raw: string | null; vendor_gstin: string | null;
  invoice_number: string | null; payment_mode: string | null; cheque_number: string | null; cheque_date: string | null;
  cheque_bank: string | null; upi_reference: string | null;
  vendor_id: string | null; suspense_id: string | null; staff_note: string | null;
  accounts_note: string | null; taxable_value: string | null; cgst: string | null; sgst: string | null; igst: string | null;
  flags: string[]; created_at: string; updated_at: string;
  departments: { name: string } | null; expense_heads: HeadOption | null; vendors: VendorOption | null;
  creator: { full_name: string } | null;
  voucher_images: { storage_path: string; page_no: number }[];
};

const s = (x: string | null) => (x === null ? "" : String(Number(x)));

export default async function ReviewVoucherPage(props: PageProps<"/review/[id]">) {
  const staff = await requireRole("accounts", "admin");
  const { id } = await props.params;
  if (!UUID_RE.test(id)) notFound();

  const supabase = await createSupabaseServerClient();
  const { data } = await supabase
    .from("vouchers")
    .select("*, departments(name), expense_heads!vouchers_head_id_fkey(id, code, name, group_name, direction), vendors!vouchers_vendor_id_fkey(id, name, default_head_id), creator:staff!vouchers_created_by_fkey(full_name), voucher_images(storage_path, page_no)")
    .eq("id", id)
    .maybeSingle();
  const v = data as unknown as V | null;
  if (!v) notFound();

  const editable = ["submitted", "queried"].includes(v.status) || (v.status === "approved" && staff.role === "admin");
  const [photos, options, { data: next }, suspenses] = await Promise.all([
    signedPhotoUrls(supabase, v.voucher_images),
    loadVoucherOptions(staff),
    supabase.from("vouchers").select("id").eq("status", "submitted").neq("id", v.id)
      .order("created_at", { ascending: true }).limit(1),
    editable ? suspenseChoices(supabase, staff, v) : null,
  ]);

  // An approved voucher may use a head or vendor that has since been deactivated: keep it in the lists.
  const { heads, vendors } = options;
  if (v.status === "approved") {
    if (v.expense_heads && !heads.some((h) => h.id === v.head_id)) heads.push(v.expense_heads);
    if (v.vendors && !vendors.some((x) => x.id === v.vendor_id)) vendors.push(v.vendors);
  }

  return (
    <>
      <div>
        <Link href="/review" className="text-sm text-zinc-500">← Review queue</Link>
        <h1 className="mt-1 flex flex-wrap items-center gap-2 text-2xl font-semibold">
          {v.voucher_no} <TypeChip type={v.type} /> <StatusChip status={v.status} />
        </h1>
        <p className="text-sm text-zinc-500">
          {v.departments?.name} · by {v.creator?.full_name} · {formatINR(v.total_amount)}
        </p>
        <EditTrailLink />
      </div>

      {v.suspense_id && <SettlesLink suspenseId={v.suspense_id} reviewer />}
      {v.type === "suspense_voucher" && <SuspensePanel voucherId={v.id} staff={staff} />}

      <div className="grid gap-6 lg:grid-cols-2">
        <section className="flex flex-col gap-2">
          {photos.length === 0 && <p className="text-sm text-zinc-500">No photos.</p>}
          {photos.map((src, i) => (
            <a key={src} href={src} target="_blank" rel="noreferrer" title="Open full size (zoom)">
              {/* eslint-disable-next-line @next/next/no-img-element -- short-lived signed URL */}
              <img src={src} alt={`Page ${i + 1}`} className="w-full rounded-xl border border-zinc-200 dark:border-zinc-800" />
            </a>
          ))}
        </section>

        <ReviewForm
          id={v.id}
          status={v.status}
          updatedAt={v.updated_at}
          isAdmin={staff.role === "admin"}
          nextId={next?.[0]?.id ?? null}
          heads={heads}
          vendors={vendors}
          suspenses={suspenses}
          staffNote={v.staff_note}
          initial={{
            type: v.type, suspenseId: v.suspense_id ?? "", voucherDate: v.voucher_date, amount: s(v.total_amount), headId: v.head_id ?? "",
            vendorName: v.vendor_name_raw ?? "", vendorId: v.vendor_id ?? "", vendorGstin: v.vendor_gstin ?? "", invoiceNumber: v.invoice_number ?? "",
            paymentMode: v.payment_mode ?? "", chequeNumber: v.cheque_number ?? "", chequeDate: v.cheque_date ?? "",
            chequeBank: v.cheque_bank ?? "", upiReference: v.upi_reference ?? "",
            taxableValue: s(v.taxable_value), cgst: s(v.cgst), sgst: s(v.sgst), igst: s(v.igst),
            accountsNote: v.accounts_note ?? "",
          }}
          flags={v.flags}
        />
      </div>

      <VoucherHistory voucherId={v.id} />
    </>
  );
}
