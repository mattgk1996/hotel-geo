import Link from "next/link";
import { requireRole } from "@/lib/auth/session";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { formatINR } from "@/lib/money";
import {
  RANGES, SPEND_TYPES, daysBetween, hoursSince, pctChange, previousRange, resolveRange, sum, totalsBy, trendWindow, type RangeKey,
} from "@/lib/dashboard";
import { PAYMENT_MODE_LABELS, VOUCHER_TYPE_LABELS, istToday, type PaymentMode, type VoucherType } from "@/lib/vouchers";
import { cardClass, fieldClass } from "@/lib/ui";
import { BarList, TrendChart } from "@/components/charts";
import { LiveRefresh } from "@/components/live-refresh";
import { fetchAll } from "@/lib/supabase/fetch-all";
import { VOUCHER_ROW_COLUMNS, VoucherList, type VoucherRow } from "@/components/voucher-list";

type Row = {
  type: string; voucher_date: string; total_amount: string; payment_mode: PaymentMode | null; vendor_name_raw: string | null;
  vendors: { name: string } | null; expense_heads: { name: string } | null; departments: { name: string } | null;
};
type Pending = { id: string; voucher_no: string; type: VoucherType; total_amount: string; vendor_name_raw: string | null; created_at: string };
type Flagged = { id: string; voucher_no: string; total_amount: string; flags: string[]; vendor_name_raw: string | null };

const RANGE_LABELS: Record<RangeKey, string> = { today: "Today", yesterday: "Yesterday", week: "This week", month: "This month", custom: "Custom" };
const n = (x: string | number | null | undefined) => Number(x ?? 0);
const amount = (r: { total_amount: string }) => n(r.total_amount);
const isSpend = (r: { type: string }) => (SPEND_TYPES as readonly string[]).includes(r.type);
const age = (h: number) => (h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`);
const FLAG_LABELS: Record<string, string> = { duplicate_suspect: "Possible duplicate", amount_mismatch: "Amount mismatch" };

export default async function DashboardPage(props: PageProps<"/dashboard">) {
  await requireRole("admin");
  const sp = await props.searchParams;
  const str = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : undefined);
  const today = istToday();
  const range = resolveRange(today, str("range"), str("from"), str("to"));
  const prev = previousRange(range);
  const trend = trendWindow(range);
  const fetchFrom = [range.from, prev.from, trend.from].sort()[0];

  const supabase = await createSupabaseServerClient();
  const { data: misc } = await supabase.from("expense_heads").select("id").eq("code", "MISC").maybeSingle();

  const [rows, suspenseRows, pendingQ, flaggedQ, miscQ, recentQ] = await Promise.all([
    fetchAll<Row>((a, b) => supabase.from("vouchers")
      .select("type, voucher_date, total_amount, payment_mode, vendor_name_raw, vendors(name), expense_heads(name), departments(name)")
      .eq("status", "approved").in("type", [...SPEND_TYPES, "sales_voucher"]).gte("voucher_date", fetchFrom).lte("voucher_date", range.to)
      .order("id").range(a, b).overrideTypes<Row[], { merge: false }>()),
    // Approved suspense vouchers and the approved purchases settling them (all time).
    fetchAll<{ type: string; total_amount: string; suspense_id: string | null }>((a, b) => supabase.from("vouchers")
      .select("type, total_amount, suspense_id").eq("status", "approved")
      .or("type.eq.suspense_voucher,suspense_id.not.is.null").order("id").range(a, b)),
    supabase.from("vouchers").select("id, voucher_no, type, total_amount, vendor_name_raw, created_at").eq("status", "submitted")
      .order("created_at", { ascending: true }).limit(1000).overrideTypes<Pending[], { merge: false }>(),
    supabase.from("vouchers").select("id, voucher_no, total_amount, flags, vendor_name_raw")
      .overlaps("flags", ["duplicate_suspect", "amount_mismatch"]).in("status", ["submitted", "approved", "queried"])
      .order("created_at", { ascending: false }).limit(20).overrideTypes<Flagged[], { merge: false }>(),
    misc
      ? supabase.from("vouchers").select("id, voucher_no, total_amount, flags, vendor_name_raw")
          .eq("head_id", misc.id).gt("total_amount", 2000).in("status", ["submitted", "approved", "queried"])
          .order("created_at", { ascending: false }).limit(20).overrideTypes<Flagged[], { merge: false }>()
      : Promise.resolve({ data: [] as Flagged[] }),
    supabase.from("vouchers").select(VOUCHER_ROW_COLUMNS).neq("status", "draft")
      .order("created_at", { ascending: false }).limit(10).overrideTypes<VoucherRow[], { merge: false }>(),
  ]);

  const within = (from: string, to: string) => rows.filter((r) => r.voucher_date >= from && r.voucher_date <= to);
  const cur = within(range.from, range.to);
  const before = within(prev.from, prev.to);
  const spend = cur.filter(isSpend);
  const spendTotal = sum(spend, amount);
  const salesTotal = sum(cur.filter((r) => r.type === "sales_voucher"), amount);
  const spendPrev = sum(before.filter(isSpend), amount);
  const salesPrev = sum(before.filter((r) => r.type === "sales_voucher"), amount);

  const suspenseGiven = sum(suspenseRows.filter((r) => r.type === "suspense_voucher"), amount);
  const suspenseSettled = sum(suspenseRows.filter((r) => r.suspense_id), amount);
  const suspenseCount = suspenseRows.filter((r) => r.type === "suspense_voucher").length;

  const pending = pendingQ.data ?? [];
  const flagged = [...(flaggedQ.data ?? []), ...(miscQ.data ?? [])].filter((v, i, a) => a.findIndex((w) => w.id === v.id) === i);

  const days = daysBetween(trend.from, trend.to);
  const trendRows = within(trend.from, trend.to);
  const byDay = (pick: (r: Row) => boolean) => {
    const m = new Map(totalsBy(trendRows.filter(pick), (r) => r.voucher_date, amount).map((t) => [t.label, t.value]));
    return days.map((d) => m.get(d) ?? 0);
  };

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">Dashboard</h1>
        <div className="flex items-center gap-3">
          <LiveRefresh tables={["vouchers"]} />
          <a href={`/api/export?from=${range.from}&to=${range.to}`} className="rounded-xl border border-zinc-300 px-3 py-1.5 text-sm font-medium dark:border-zinc-700">
            Export to Excel
          </a>
        </div>
      </div>

      {/* One range drives every number below except the pending queue and suspense balance. */}
      <form className="flex flex-wrap items-center gap-2">
        <div className="flex rounded-full bg-zinc-100 p-1 dark:bg-zinc-800">
          {RANGES.filter((r) => r !== "custom").map((r) => (
            <Link key={r} href={`/dashboard?range=${r}`}
              className={`rounded-full px-3 py-1 text-sm ${range.key === r ? "bg-white font-medium shadow-sm dark:bg-zinc-950" : "text-zinc-600 dark:text-zinc-400"}`}>
              {RANGE_LABELS[r]}
            </Link>
          ))}
        </div>
        <input type="hidden" name="range" value="custom" />
        <input type="date" name="from" defaultValue={range.from} className={`${fieldClass} w-auto py-1.5 text-sm`} aria-label="From" />
        <span className="text-zinc-400">–</span>
        <input type="date" name="to" defaultValue={range.to} className={`${fieldClass} w-auto py-1.5 text-sm`} aria-label="To" />
        <button className={`rounded-full px-3 py-1.5 text-sm ${range.key === "custom" ? "bg-emerald-700 text-white" : "border border-zinc-300 dark:border-zinc-700"}`}>Apply</button>
      </form>

      <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile label={`Spend · ${range.label}`} value={formatINR(spendTotal)} sub={change(spendTotal, spendPrev, prev.label)} />
        <Tile label={`Sales · ${range.label}`} value={formatINR(salesTotal)} sub={change(salesTotal, salesPrev, prev.label)} />
        <Tile label="Waiting for your review" value={String(pending.length)} href="/review"
          sub={pending.length ? `${formatINR(sum(pending, amount))} · oldest ${age(hoursSince(pending[0].created_at))}` : "All clear"} />
        <Tile label="Suspense outstanding" value={formatINR(Math.max(0, suspenseGiven - suspenseSettled))}
          sub={suspenseCount ? `${formatINR(suspenseGiven)} given · ${formatINR(suspenseSettled)} billed` : "None"} />
      </section>

      <Card title="Daily spend and sales" note={trend.from === range.from ? range.label : "Last 14 days"}>
        <TrendChart days={days} label="Daily approved spend and sales"
          series={[
            { name: "Spend", color: "var(--series-spend)", values: byDay(isSpend) },
            { name: "Sales", color: "var(--series-sales)", values: byDay((r) => r.type === "sales_voucher") },
          ]} />
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Spend by head" note={range.label}>
          <BarList items={totalsBy(spend, (r) => r.expense_heads?.name ?? "No head", amount)} />
        </Card>
        <Card title="Top vendors" note={range.label}>
          <BarList items={totalsBy(spend, (r) => r.vendors?.name ?? r.vendor_name_raw ?? "Unknown", amount)} />
        </Card>
        <Card title="Spend by department" note={range.label}>
          <BarList items={totalsBy(spend, (r) => r.departments?.name ?? "No department", amount)} />
        </Card>
        <Card title="Spend by payment mode" note={range.label}>
          <BarList items={totalsBy(spend, (r) => (r.payment_mode ? PAYMENT_MODE_LABELS[r.payment_mode] : "Not set"), amount)} />
        </Card>
      </div>

      <Card title="Needs attention">
        {!pending.length && !flagged.length ? <p className="text-sm text-zinc-500">✓ Nothing waiting for review and no flags.</p> : (
          <ul className="flex flex-col divide-y divide-zinc-200 text-sm dark:divide-zinc-800">
            {pending.slice(0, 5).map((v) => (
              <AttentionRow key={v.id} href={`/review/${v.id}`} no={v.voucher_no} party={v.vendor_name_raw}
                what={`${VOUCHER_TYPE_LABELS[v.type] ?? v.type} · waiting ${age(hoursSince(v.created_at))}`} amount={v.total_amount} />
            ))}
            {pending.length > 5 && (
              <li className="py-2"><Link href="/review" className="text-emerald-700 hover:underline dark:text-emerald-400">All {pending.length} waiting →</Link></li>
            )}
            {flagged.map((v) => (
              <AttentionRow key={v.id} href={`/review/${v.id}`} no={v.voucher_no} party={v.vendor_name_raw} warn
                what={v.flags.map((f) => FLAG_LABELS[f]).filter(Boolean).join(", ") || "Misc over ₹2,000"} amount={v.total_amount} />
            ))}
          </ul>
        )}
      </Card>

      <VoucherList title="Latest vouchers" rows={recentQ.data ?? []} empty="No vouchers yet." />
    </>
  );
}

function change(cur: number, prev: number, label: string): string {
  const pct = pctChange(cur, prev);
  if (pct === null) return cur ? `Nothing ${label}` : "—";
  return `${pct >= 0 ? "▲" : "▼"} ${Math.abs(pct)}% vs ${label}`;
}

function Tile({ label, value, sub, href }: { label: string; value: string; sub?: string; href?: string }) {
  const body = (
    <>
      <p className="text-xs text-zinc-500">{label}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums">{value}</p>
      {sub && <p className="mt-1 text-xs text-zinc-500">{sub}</p>}
    </>
  );
  return href
    ? <Link href={href} className={`${cardClass} hover:border-emerald-600`}>{body}</Link>
    : <div className={cardClass}>{body}</div>;
}

function Card({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
  return (
    <section className={cardClass}>
      <h2 className="mb-3 flex items-baseline justify-between gap-2 font-semibold">
        {title} {note && <span className="text-xs font-normal text-zinc-500">{note}</span>}
      </h2>
      {children}
    </section>
  );
}

function AttentionRow({ href, no, party, what, amount, warn }: { href: string; no: string; party: string | null; what: string; amount: string; warn?: boolean }) {
  return (
    <li>
      <Link href={href} className="flex items-center justify-between gap-3 py-2 hover:underline">
        <span className="min-w-0">
          <span className="block truncate font-medium">{warn && "⚠ "}{no} · {party ?? "—"}</span>
          <span className="block text-xs text-zinc-500">{what}</span>
        </span>
        <span className="shrink-0 tabular-nums">{formatINR(amount)}</span>
      </Link>
    </li>
  );
}
