import type { CurrentStaff } from "@/lib/auth/session";
import { canReview } from "@/lib/auth/roles";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { formatINR } from "@/lib/money";
import { signedPhotoUrls } from "@/lib/voucher-photos";
import { MAX_PAGES, istToday } from "@/lib/vouchers";
import { cardClass } from "@/lib/ui";
import { PayAdvanceForm } from "@/components/pay-advance-form";

type Advance = {
  id: string; status: string; total_amount: string; vendor_name_raw: string | null;
  request_date: string | null; advance_paid_on: string | null; voucher_images: { storage_path: string; page_no: number }[];
};

const shown = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** Payment step of a salary advance: request → approval → paid with the signed voucher (pages 5–8). */
export async function AdvancePanel({ v, staff }: { v: Advance; staff: CurrentStaff }) {
  const paidPages = v.voucher_images.filter((i) => i.page_no > MAX_PAGES);
  const photos = await signedPhotoUrls(await createSupabaseServerClient(), paidPages);
  const due = v.status === "approved" && !v.advance_paid_on;
  if (!due && !v.advance_paid_on && !["submitted", "queried"].includes(v.status)) return null;

  return (
    <section className={cardClass}>
      <h2 className="font-semibold">Payment</h2>
      <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
        {v.request_date && <>Requested {shown(v.request_date)} · </>}
        {v.advance_paid_on ? (
          <span className="font-semibold text-emerald-700 dark:text-emerald-400">Paid {formatINR(v.total_amount)} on {shown(v.advance_paid_on)}</span>
        ) : due ? (
          <span className="font-semibold">Approved: {formatINR(v.total_amount)} to pay to {v.vendor_name_raw}</span>
        ) : "Can be paid once it is approved."}
      </p>
      {photos.length > 0 && (
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {photos.map((src, i) => (
            <a key={src} href={src} target="_blank" rel="noreferrer">
              {/* eslint-disable-next-line @next/next/no-img-element -- short-lived signed URL */}
              <img src={src} alt={`Signed voucher ${i + 1}`} className="aspect-[3/4] w-full rounded-xl border border-zinc-200 object-cover dark:border-zinc-800" />
            </a>
          ))}
        </div>
      )}
      {due && (canReview(staff.role)
        ? <PayAdvanceForm id={v.id} today={istToday()} uploaded={paidPages.length} />
        : <p className="mt-2 text-xs text-zinc-500">Accounts will pay it and add the signed voucher.</p>)}
    </section>
  );
}
