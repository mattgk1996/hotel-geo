import Link from "next/link";
import { requireRole } from "@/lib/auth/session";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { formatINR } from "@/lib/money";
import { PAID_ONLY, RANGES, SPEND_TYPES, hoursSince, pctChange, previousRange, resolveRange, sum, suspenseTopUps, type DateRange, type RangeKey } from "@/lib/dashboard";
import { PAYMENT_MODE_LABELS, istToday, type PaymentMode } from "@/lib/vouchers";
import { cardClass, fieldClass } from "@/lib/ui";
import { LiveRefresh } from "@/components/live-refresh";
import { fetchAll } from "@/lib/supabase/fetch-all";

type Row = {
  id: string; type: string; voucher_no: string; voucher_date: string; total_amount: string; payment_mode: PaymentMode | null;
  vendor_name_raw: string | null; suspense_id: string | null; vendors: { name: string } | null;
  expense_heads: { name: string; group_name: string } | null; departments: { name: string } | null;
};
type Flagged = { id: string; voucher_no: string; total_amount: string; flags: string[]; vendor_name_raw: string | null };

const RANGE_LABELS: Record<RangeKey, string> = { today: "Today", week: "This week", month: "This month", custom: "Custom" };
/** Header for the comparison column; month and week compare the same days so far. */
const PREV_LABELS: Record<RangeKey, string> = { today: "Yesterday", week: "Last week", month: "Last month", custom: "Before" };
const FLAG_LABELS: Record<string, string> = { duplicate_suspect: "Possible duplicate", amount_mismatch: "Amount mismatch" };

/** The ways to break spend down; `group` (heads only) adds subtotal rows. */
const VIEWS = {
  head: { label: "Head", key: (r: Row) => r.expense_heads?.name ?? "No head", group: (r: Row) => r.expense_heads?.group_name ?? "Other" },
  vendor: { label: "Vendor", key: (r: Row) => r.type === "staff_advance" ? `${r.vendor_name_raw ?? "Unknown"} (staff advance)` : r.vendors?.name ?? r.vendor_name_raw ?? "Unknown", group: null },
  department: { label: "Department", key: (r: Row) => r.departments?.name ?? "No department", group: null },
  mode: { label: "Payment mode", key: (r: Row) => (r.payment_mode ? PAYMENT_MODE_LABELS[r.payment_mode] : "Not set"), group: null },
} as const;
type ViewKey = keyof typeof VIEWS;
const MAX_ROWS = 25;

const amount = (r: { total_amount: string }) => Number(r.total_amount ?? 0);
const age = (h: number) => (h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`);
const shortDate = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
const istDay = (iso: string) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date(iso));
const span = (from: string, to: string) => (from === to ? shortDate(from) : `${shortDate(from)} – ${shortDate(to)}`);

export default async function DashboardPage(props: PageProps<"/dashboard">) {
  await requireRole("accounts", "admin");
  const sp = await props.searchParams;
  const str = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : undefined);
  const range = resolveRange(istToday(), str("range"), str("from"), str("to"));
  const prev = previousRange(range);
  const view: ViewKey = (str("by") ?? "") in VIEWS ? (str("by") as ViewKey) : "head";
  const selected = str("sel");
  // "Custom" stays selected (showing the date pickers) even before valid dates are applied.
  const shownKey: RangeKey = str("range") === "custom" ? "custom" : range.key;
  const href = (p: { by?: ViewKey; sel?: string }) => dashboardHref(range, p.by ?? view, p.sel);

  const supabase = await createSupabaseServerClient();
  const { data: misc } = await supabase.from("expense_heads").select("id").eq("code", "MISC").maybeSingle();

  const [rows, suspenseRows, pendingQ, flaggedQ, miscQ, toPayQ] = await Promise.all([
    fetchAll<Row>((a, b) => supabase.from("vouchers")
      .select("id, type, voucher_no, voucher_date, total_amount, payment_mode, vendor_name_raw, suspense_id, vendors(name), expense_heads(name, group_name), departments(name)")
      .eq("status", "approved").in("type", SPEND_TYPES).or(PAID_ONLY).gte("voucher_date", prev.from < range.from ? prev.from : range.from).lte("voucher_date", range.to)
      .order("id").range(a, b).overrideTypes<Row[], { merge: false }>()),
    // Approved suspense vouchers and the approved purchases settling them (all time).
    fetchAll<{ id: string; type: string; voucher_date: string; total_amount: string; suspense_id: string | null;
      suspense_returned: string | null; suspense_closed_at: string | null }>((a, b) => supabase.from("vouchers")
      .select("id, type, voucher_date, total_amount, suspense_id, suspense_returned, suspense_closed_at").eq("status", "approved")
      .or("type.eq.suspense_voucher,suspense_id.not.is.null").order("id").range(a, b)),
    supabase.from("vouchers").select("total_amount, created_at").eq("status", "submitted")
      .order("created_at", { ascending: true }).limit(1000),
    supabase.from("vouchers").select("id, voucher_no, total_amount, flags, vendor_name_raw")
      .overlaps("flags", ["duplicate_suspect", "amount_mismatch"]).in("status", ["submitted", "approved", "queried"])
      .order("created_at", { ascending: false }).limit(20).overrideTypes<Flagged[], { merge: false }>(),
    misc
      ? supabase.from("vouchers").select("id, voucher_no, total_amount, flags, vendor_name_raw")
          .eq("head_id", misc.id).gt("total_amount", 2000).in("status", ["submitted", "approved", "queried"])
          .order("created_at", { ascending: false }).limit(20).overrideTypes<Flagged[], { merge: false }>()
      : Promise.resolve({ data: [] as Flagged[] }),
    supabase.from("vouchers").select("total_amount").eq("type", "staff_advance").eq("status", "approved").is("advance_paid_on", null).limit(1000),
  ]);

  const cur = rows.filter((r) => r.voucher_date >= range.from && r.voucher_date <= range.to);
  const before = rows.filter((r) => r.voucher_date >= prev.from && r.voucher_date <= prev.to);
  const total = sum(cur, amount);
  const totalPrev = sum(before, amount);
  const pct = pctChange(total, totalPrev);

  const pending = pendingQ.data ?? [];
  const toPay = toPayQ.data ?? [];
  // Open suspense (all time): each unclosed suspense voucher's cash not yet covered by approved bills.
  const billed = new Map<string, number>();
  for (const r of suspenseRows) if (r.suspense_id) billed.set(r.suspense_id, (billed.get(r.suspense_id) ?? 0) + amount(r));
  const suspenseVouchers = suspenseRows.filter((r) => r.type === "suspense_voucher");
  const suspenseOpen = sum(suspenseVouchers.filter((r) => !r.suspense_closed_at), (r) => Math.max(0, amount(r) - (billed.get(r.id) ?? 0)));
  // Cash outflow counts cash when it leaves: purchases paid directly, plus suspense cash handed out in the
  // range. Purchases settling a suspense voucher were paid from that cash, so only the part of a bill
  // above the cash given counts, on the bill's date.
  const advances = sum(cur.filter((r) => r.type === "staff_advance"), amount);
  const direct = sum(cur.filter((r) => !r.suspense_id && r.type !== "staff_advance"), amount);
  const inRange = (d: string) => d >= range.from && d <= range.to;
  const suspenseGivenInRange = sum(suspenseVouchers.filter((r) => inRange(r.voucher_date)), amount);
  const topUpsInRange = sum(suspenseTopUps(suspenseRows).filter((t) => inRange(t.date)), (t) => t.amount);
  // Unspent suspense cash handed back comes off the outflow on the day the voucher was closed.
  const returnedInRange = sum(suspenseVouchers.filter((r) => r.suspense_closed_at && inRange(istDay(r.suspense_closed_at))), (r) => Number(r.suspense_returned ?? 0));
  const flagged = [...(flaggedQ.data ?? []), ...(miscQ.data ?? [])].filter((v, i, a) => a.findIndex((w) => w.id === v.id) === i);

  const { key, group } = VIEWS[view];
  const lines = breakdown(cur, before, key, group);
  const top = Math.max(0, ...lines.filter((l) => l.kind === "row").map((l) => l.cur));
  const detail = selected ? cur.filter((r) => key(r) === selected).sort((a, b) => b.voucher_date.localeCompare(a.voucher_date)) : [];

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

      <div className="flex flex-wrap items-center gap-2">
        <div className="flex rounded-full bg-zinc-100 p-1 dark:bg-zinc-800">
          {RANGES.map((r) => (
            <Link key={r} href={r === "custom" ? `/dashboard?range=custom&by=${view}&from=${range.from}&to=${range.to}` : `/dashboard?range=${r}&by=${view}`}
              className={`rounded-full px-3 py-1 text-sm ${shownKey === r ? "bg-emerald-700 font-medium text-white shadow-sm" : "text-zinc-600 dark:text-zinc-400"}`}>
              {RANGE_LABELS[r]}
            </Link>
          ))}
        </div>
        {shownKey === "custom" && (
          <form className="flex flex-wrap items-center gap-2">
            <input type="hidden" name="range" value="custom" />
            <input type="hidden" name="by" value={view} />
            <input type="date" name="from" defaultValue={range.from} className={`${fieldClass} w-auto py-1.5 text-sm`} aria-label="From" />
            <span className="text-zinc-400">–</span>
            <input type="date" name="to" defaultValue={range.to} className={`${fieldClass} w-auto py-1.5 text-sm`} aria-label="To" />
            <button className="rounded-full bg-emerald-700 px-3 py-1.5 text-sm text-white">Apply</button>
          </form>
        )}
      </div>

      {/* Headline */}
      <section className="rounded-2xl bg-gradient-to-br from-emerald-700 to-emerald-900 p-5 text-white shadow-sm">
        <p className="text-sm text-emerald-100">Expense (approved) · {range.label} ({span(range.from, range.to)})</p>
        <p className="mt-1 text-4xl font-semibold tabular-nums">{formatINR(total)}</p>
        <div className="mt-3 flex items-baseline justify-between gap-3 rounded-xl bg-white/10 px-3 py-2">
          <span className="text-sm text-emerald-100">
            Cash outflow
            <span className="block text-xs">
              {formatINR(direct)} paid directly + {formatINR(suspenseGivenInRange)} suspense given
              {advances > 0 && <> + {formatINR(advances)} salary advances</>}
              {topUpsInRange > 0 && <> + {formatINR(topUpsInRange)} paid over suspense</>}
              {returnedInRange > 0 && <> − {formatINR(returnedInRange)} returned</>}
            </span>
          </span>
          <span className="text-2xl font-semibold tabular-nums">{formatINR(direct + advances + suspenseGivenInRange + topUpsInRange - returnedInRange)}</span>
        </div>
        <p className="mt-2 text-sm text-emerald-100">
          Expense {pct === null ? `— nothing spent ${prev.label}` : `${pct >= 0 ? "▲" : "▼"} ${Math.abs(pct)}% vs ${prev.label}`} ({formatINR(totalPrev)}, {span(prev.from, prev.to)})
        </p>
        <div className="mt-3 flex flex-wrap gap-2 text-sm">
          <Link href="/review" className="rounded-full bg-white/15 px-3 py-1 hover:bg-white/25">
            {pending.length
              ? <><span className="font-semibold">{pending.length}</span> to approve · {formatINR(sum(pending, amount))} · oldest {age(hoursSince(pending[0].created_at))} →</>
              : "Nothing to approve ✓"}
          </Link>
          {toPay.length > 0 && (
            <Link href="/vouchers?type=staff_advance&status=approved&due=1" className="rounded-full bg-white/15 px-3 py-1 hover:bg-white/25">
              <span className="font-semibold">{toPay.length}</span> salary {toPay.length === 1 ? "advance" : "advances"} to pay · {formatINR(sum(toPay, amount))} →
            </Link>
          )}
          {suspenseOpen > 0 && (
            <span className="rounded-full bg-white/15 px-3 py-1">All open suspense · {formatINR(suspenseOpen)}</span>
          )}
          {flagged.length > 0 && (
            <a href="#flags" className="rounded-full bg-amber-300 px-3 py-1 font-medium text-amber-950 hover:bg-amber-200">⚠ {flagged.length} flagged</a>
          )}
        </div>
      </section>

      {/* Breakdown table */}
      <section className={cardClass}>
        <nav className="-mx-1 mb-3 flex gap-1 overflow-x-auto text-sm">
          {(Object.keys(VIEWS) as ViewKey[]).map((v) => (
            <Link key={v} href={href({ by: v })}
              className={`whitespace-nowrap rounded-lg px-3 py-1.5 ${v === view ? "bg-emerald-100 font-medium text-emerald-900 dark:bg-emerald-900/60 dark:text-emerald-100" : "text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800"}`}>
              By {VIEWS[v].label.toLowerCase()}
            </Link>
          ))}
        </nav>
        {!lines.length ? <p className="text-sm text-zinc-500">No approved spend in either period.</p> : (
          <table className="w-full text-sm tabular-nums">
            <thead className="text-xs text-zinc-500">
              <tr className="border-b border-zinc-200 dark:border-zinc-800">
                <th className="py-2 text-left font-normal">{VIEWS[view].label}</th>
                <th className="py-2 text-right font-normal">{range.label}</th>
                <th className="hidden py-2 text-right font-normal sm:table-cell">Share</th>
                <th className="py-2 text-right font-normal" title={span(prev.from, prev.to)}>{PREV_LABELS[range.key]}</th>
                <th className="py-2 text-right font-normal">Change</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((l) => l.kind === "group" ? (
                <tr key={`g:${l.label}`} className="border-b border-emerald-100 bg-emerald-50/70 font-medium dark:border-emerald-900/50 dark:bg-emerald-950/30">
                  <td className="py-1.5 pl-1 text-xs uppercase tracking-wide text-emerald-800 dark:text-emerald-300">{l.label}</td>
                  <td className="py-1.5 text-right">{formatINR(l.cur)}</td>
                  <td className="hidden py-1.5 text-right text-zinc-500 sm:table-cell">{share(l.cur, total)}</td>
                  <td className="py-1.5 text-right text-zinc-500">{formatINR(l.prev)}</td>
                  <td className="py-1.5 text-right"><Change cur={l.cur} prev={l.prev} /></td>
                </tr>
              ) : (
                <tr key={l.label} className={`border-b border-zinc-100 last:border-0 dark:border-zinc-800/60 ${l.label === selected ? "bg-emerald-50 dark:bg-emerald-950/40" : ""}`}>
                  <td className="max-w-0 py-2 pr-3">
                    {l.cur > 0 && !l.rest ? (
                      <Link href={l.label === selected ? href({}) : `${href({ sel: l.label })}#detail`} className="block truncate hover:underline">{l.label}</Link>
                    ) : <span className="block truncate text-zinc-500">{l.label}</span>}
                    {top > 0 && l.cur > 0 && (
                      <span className="mt-1 block h-1.5 rounded-full" style={{ width: `${Math.max(2, (l.cur / top) * 100)}%`, background: "var(--series-spend)" }} />
                    )}
                  </td>
                  <td className="py-2 text-right">{formatINR(l.cur)}</td>
                  <td className="hidden py-2 text-right text-zinc-500 sm:table-cell">{share(l.cur, total)}</td>
                  <td className="py-2 text-right text-zinc-500">{formatINR(l.prev)}</td>
                  <td className="py-2 text-right"><Change cur={l.cur} prev={l.prev} /></td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t-2 border-zinc-300 font-semibold dark:border-zinc-700">
                <td className="py-2">Total</td>
                <td className="py-2 text-right">{formatINR(total)}</td>
                <td className="hidden py-2 sm:table-cell" />
                <td className="py-2 text-right">{formatINR(totalPrev)}</td>
                <td className="py-2 text-right"><Change cur={total} prev={totalPrev} /></td>
              </tr>
            </tfoot>
          </table>
        )}
        <p className="mt-3 text-xs text-zinc-500">
          “{PREV_LABELS[range.key]}” is {prev.label} ({span(prev.from, prev.to)}). ▲ red = spent more, ▼ green = spent less, ⚠ = up 50% or more and at least ₹5,000. Tap a row for its vouchers.
        </p>
      </section>

      {selected && (
        <section id="detail" className={cardClass}>
          <h2 className="mb-2 flex items-baseline justify-between gap-2 font-semibold">
            {selected} <Link href={href({})} className="text-sm font-normal text-zinc-500 hover:underline">Close</Link>
          </h2>
          {!detail.length ? <p className="text-sm text-zinc-500">No approved vouchers in this range.</p> : (
            <ul className="divide-y divide-zinc-200 text-sm dark:divide-zinc-800">
              {detail.map((v) => (
                <li key={v.id}>
                  <Link href={`/review/${v.id}`} className="flex items-center justify-between gap-3 py-2 hover:underline">
                    <span className="min-w-0">
                      <span className="block truncate font-medium">{v.voucher_no} · {v.vendors?.name ?? v.vendor_name_raw ?? "—"}</span>
                      <span className="block text-xs text-zinc-500">{shortDate(v.voucher_date)} · {v.expense_heads?.name ?? "No head"}</span>
                    </span>
                    <span className="shrink-0 tabular-nums">{formatINR(v.total_amount)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {flagged.length > 0 && (
        <section id="flags" className={cardClass}>
          <h2 className="mb-2 font-semibold">Flagged</h2>
          <ul className="divide-y divide-zinc-200 text-sm dark:divide-zinc-800">
            {flagged.map((v) => (
              <li key={v.id}>
                <Link href={`/review/${v.id}`} className="flex items-center justify-between gap-3 py-2 hover:underline">
                  <span className="min-w-0">
                    <span className="block truncate font-medium">⚠ {v.voucher_no} · {v.vendor_name_raw ?? "—"}</span>
                    <span className="block text-xs text-zinc-500">{v.flags.map((f) => FLAG_LABELS[f]).filter(Boolean).join(", ") || "Miscellaneous over ₹2,000"}</span>
                  </span>
                  <span className="shrink-0 tabular-nums">{formatINR(v.total_amount)}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

type Line = { kind: "row" | "group"; label: string; cur: number; prev: number; rest?: boolean };

/** Current vs previous totals per key, largest first; heads are grouped with subtotal rows. Long tails fold into one row. */
function breakdown(cur: Row[], before: Row[], key: (r: Row) => string, group: ((r: Row) => string) | null): Line[] {
  const m = new Map<string, { group: string; cur: number; prev: number }>();
  const add = (r: Row, field: "cur" | "prev") => {
    const k = key(r);
    const e = m.get(k) ?? { group: group ? group(r) : "", cur: 0, prev: 0 };
    e[field] += amount(r);
    m.set(k, e);
  };
  cur.forEach((r) => add(r, "cur"));
  before.forEach((r) => add(r, "prev"));
  const byCur = (a: { cur: number; prev: number }, b: { cur: number; prev: number }) => b.cur - a.cur || b.prev - a.prev;
  const items = [...m.entries()].map(([label, e]) => ({ kind: "row" as const, label, ...e })).sort(byCur);

  if (!group) {
    if (items.length <= MAX_ROWS) return items;
    const rest = items.slice(MAX_ROWS - 1);
    return [...items.slice(0, MAX_ROWS - 1), { kind: "row", label: `${rest.length} others`, rest: true, cur: sum(rest, (r) => r.cur), prev: sum(rest, (r) => r.prev) }];
  }
  const groups = [...new Set(items.map((i) => i.group))]
    .map((g) => { const its = items.filter((i) => i.group === g); return { g, its, cur: sum(its, (i) => i.cur), prev: sum(its, (i) => i.prev) }; })
    .sort(byCur);
  return groups.flatMap(({ g, its, cur: c, prev: p }) => [{ kind: "group" as const, label: g, cur: c, prev: p }, ...its]);
}

function Change({ cur, prev }: { cur: number; prev: number }) {
  if (!prev) return <span className="text-zinc-500">{cur ? "new" : "—"}</span>;
  const pct = Math.round(((cur - prev) / prev) * 100);
  const unusual = pct >= 50 && cur - prev >= 5000;
  const tone = unusual ? "rounded bg-amber-100 px-1.5 font-medium text-amber-900 dark:bg-amber-900/50 dark:text-amber-200"
    : pct > 0 ? "text-red-700 dark:text-red-400" : pct < 0 ? "text-emerald-700 dark:text-emerald-400" : "text-zinc-500";
  return (
    <span className={tone} title={unusual ? "Unusual rise" : pct > 0 ? "Spent more" : pct < 0 ? "Spent less" : undefined}>
      {pct === 0 ? "0%" : `${pct > 0 ? "▲" : "▼"}${Math.abs(pct)}%`}{unusual && " ⚠"}
    </span>
  );
}

const share = (part: number, whole: number) => (whole ? `${Math.round((part / whole) * 100)}%` : "—");

function dashboardHref(range: DateRange, by: ViewKey, sel?: string): string {
  const q = new URLSearchParams({ range: range.key, by });
  if (range.key === "custom") { q.set("from", range.from); q.set("to", range.to); }
  if (sel) q.set("sel", sel);
  return `/dashboard?${q}`;
}
