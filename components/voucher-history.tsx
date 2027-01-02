import { createSupabaseServerClient } from "@/lib/supabase/server";
import { formatINR } from "@/lib/money";
import { PAYMENT_MODE_LABELS, STATUS_LABELS, VOUCHER_TYPE_LABELS, type PaymentMode, type VoucherType } from "@/lib/vouchers";

type Values = Record<string, unknown>;
type Entry = {
  id: string;
  action: string;
  at: string;
  before: Values | null;
  after: Values | null;
  actor_staff_id: string | null;
  actor: { full_name: string } | null;
};
type Change = { key: string; label: string; from: string; to: string };

/** Fields shown in the trail, in display order. Notes, status and review stamps are shown separately. */
const FIELDS: Record<string, { label: string; kind?: "money" | "date" | "type" | "mode" | "head" | "vendor" | "department" | "suspense" | "istDay" }> = {
  type: { label: "Type", kind: "type" },
  suspense_id: { label: "Against suspense voucher", kind: "suspense" },
  department_id: { label: "Department", kind: "department" },
  voucher_date: { label: "Date", kind: "date" },
  total_amount: { label: "Amount", kind: "money" },
  head_id: { label: "Head", kind: "head" },
  vendor_name_raw: { label: "Vendor / name" },
  vendor_id: { label: "Linked vendor", kind: "vendor" },
  vendor_gstin: { label: "Vendor GSTIN" },
  invoice_number: { label: "Invoice no." },
  payment_mode: { label: "Payment mode", kind: "mode" },
  upi_reference: { label: "UPI ref." },
  cheque_number: { label: "Cheque no." },
  cheque_date: { label: "Cheque date", kind: "date" },
  cheque_bank: { label: "Cheque bank" },
  taxable_value: { label: "Taxable value", kind: "money" },
  cgst: { label: "CGST", kind: "money" },
  sgst: { label: "SGST", kind: "money" },
  igst: { label: "IGST", kind: "money" },
  suspense_closed_at: { label: "Closed on", kind: "istDay" },
  suspense_returned: { label: "Cash returned", kind: "money" },
  advance_paid_on: { label: "Advance paid on", kind: "date" }, // legacy
};

const timeZone = process.env.APP_TIMEZONE || "Asia/Kolkata";
const when = new Intl.DateTimeFormat("en-IN", {
  timeZone, day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit",
});
const day = new Intl.DateTimeFormat("en-IN", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });

const istDay = new Intl.DateTimeFormat("en-IN", { timeZone, day: "numeric", month: "short", year: "numeric" });

/** Link from the top of a voucher page down to its edit trail. */
export function EditTrailLink() {
  return <a href="#edit-trail" className="text-sm font-medium text-emerald-700">Edit trail ↓</a>;
}

/** Who changed what, from which value to which, and when, plus the query/reply notes. Reads audit_log. */
export async function VoucherHistory({ voucherId }: { voucherId: string }) {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from("audit_log")
    .select("id, action, at, before, after, actor_staff_id, actor:staff(full_name)")
    .eq("entity", "vouchers")
    .eq("entity_id", voucherId)
    .order("at", { ascending: true })
    .overrideTypes<Entry[], { merge: false }>();

  // Heads, vendors and departments are logged as ids: look up the names this trail needs.
  const edits = (data ?? []).filter((e) => e.action !== "create");
  const ids = (key: string) =>
    [...new Set(edits.flatMap((e) => [e.before?.[key], e.after?.[key]]).filter((x): x is string => typeof x === "string"))];
  const names = new Map<string, string>();
  await Promise.all(
    ([["expense_heads", "head_id"], ["vendors", "vendor_id"], ["departments", "department_id"]] as const).map(async ([table, key]) => {
      const wanted = ids(key);
      if (!wanted.length) return;
      const { data: found } = await supabase.from(table).select("id, name").in("id", wanted);
      for (const r of found ?? []) names.set(r.id as string, r.name as string);
    }),
  );
  const suspenseIds = ids("suspense_id");
  if (suspenseIds.length) {
    const { data: found } = await supabase.from("vouchers").select("id, voucher_no").in("id", suspenseIds);
    for (const r of found ?? []) names.set(r.id as string, r.voucher_no as string);
  }

  const show = (key: string, value: unknown): string => {
    if (value === null || value === undefined || value === "") return "blank";
    const text = String(value);
    switch (FIELDS[key].kind) {
      case "money": return formatINR(text);
      case "date": return day.format(new Date(`${text}T00:00:00Z`));
      case "istDay": return istDay.format(new Date(text));
      case "type": return VOUCHER_TYPE_LABELS[text as VoucherType] ?? text;
      case "mode": return PAYMENT_MODE_LABELS[text as PaymentMode] ?? text;
      case "head": case "vendor": case "department": case "suspense": return names.get(text) ?? "unknown";
      default: return text;
    }
  };

  return (
    <section id="edit-trail" className="scroll-mt-20">
      <h2 className="mb-2 text-lg font-semibold">Edit trail</h2>
      {error && <p className="text-sm text-red-700 dark:text-red-300">Couldn&apos;t load the edit trail. Refresh to try again.</p>}
      <ol className="flex flex-col gap-4 border-l-2 border-zinc-200 pl-4 text-sm dark:border-zinc-800">
        {(data ?? []).map((e) => {
          const before = e.before ?? {};
          const after = e.after ?? {};
          const created = e.action === "create";
          const status = e.action.startsWith("status:") ? e.action.split("->")[1] : null;
          const title = created ? "Created"
            : status ? STATUS_LABELS[status] ?? status
            : after.suspense_closed_at ? "Suspense closed"
            : "Edited";
          const changes: Change[] = created ? [] : Object.keys(FIELDS)
            .filter((k) => k in after)
            .map((k) => ({ key: k, label: FIELDS[k].label, from: show(k, before[k]), to: show(k, after[k]) }));
          return (
            <li key={e.id}>
              <p className="font-medium">{title}</p>
              {/* FO can't read other people's staff rows, so a reviewer's name is hidden from them. */}
              <p className="text-xs text-zinc-500">
                {when.format(new Date(e.at))} · {e.actor?.full_name ?? (e.actor_staff_id ? "Accounts / Admin" : "System")}
              </p>
              {changes.length > 0 && (
                <dl className="mt-1 flex flex-col gap-1">
                  {changes.map((c) => (
                    <div key={c.key} className="break-words">
                      <dt className="inline text-zinc-500">{c.label}: </dt>
                      <dd className="inline">
                        <span className="sr-only">from </span>
                        <span className="text-zinc-500 line-through">{c.from}</span>
                        <span aria-hidden> → </span>
                        <span className="sr-only"> to </span>
                        <span className="font-medium">{c.to}</span>
                      </dd>
                    </div>
                  ))}
                </dl>
              )}
              <Note label="Accounts note" value={after.accounts_note} removed={!created && "accounts_note" in after} tone="bg-amber-50 text-amber-900 dark:bg-amber-950 dark:text-amber-200" />
              <Note label="Staff note" value={after.staff_note} removed={!created && "staff_note" in after} tone="bg-zinc-100 dark:bg-zinc-900" />
              <Note label="Closing note" value={after.suspense_close_note} removed={false} tone="bg-zinc-100 dark:bg-zinc-900" />
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** A note as written in this step. The earlier wording stays visible in the step that wrote it. */
function Note({ label, value, removed, tone }: { label: string; value: unknown; removed: boolean; tone: string }) {
  if (typeof value === "string" && value) {
    return <p className={`mt-1 rounded-lg p-2 ${tone}`}><span className="font-semibold">{label}: </span>{value}</p>;
  }
  return removed ? <p className="mt-1 text-zinc-500">{label} removed</p> : null;
}
