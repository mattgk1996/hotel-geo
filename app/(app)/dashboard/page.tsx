import Link from "next/link";
import { requireRole } from "@/lib/auth/session";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { formatINR } from "@/lib/money";
import {
  RANGES, SPEND_TYPES, dayBook, daysBetween, hoursSince, previousRange, resolveRange, sum,
  type BookEntry, type DateRange, type RangeKey,
} from "@/lib/dashboard";
import { istToday } from "@/lib/vouchers";
import { cardClass, fieldClass } from "@/lib/ui";
import { LiveRefresh } from "@/components/live-refresh";
import { TypeChip } from "@/components/voucher-type";
import { fetchAll } from "@/lib/supabase/fetch-all";

type Row = {
  id: string; type: string; voucher_no: string; voucher_date: string; total_amount: string; vendor_name_raw: string | null;
  suspense_id: string | null; head_id: string | null; vendors: { name: string } | null; expense_heads: { name: string } | null;
};
type SuspenseRow = {
  id: string; type: string; voucher_no: string; voucher_date: string; total_amount: string; vendor_name_raw: string | null;
  suspense_id: string | null; suspense_returned: string | null; suspense_closed_at: string | null;
};
type Entry = BookEntry<Row, SuspenseRow & { closedOn: string | null }>;
type Flagged = { id: string; voucher_no: string; total_amount: string; flags: string[]; vendor_name_raw: string | null };

const RANGE_LABELS: Record<RangeKey, string> = { today: "Today", week: "This week", month: "This month", custom: "Custom" };
const FLAG_LABELS: Record<string, string> = { duplicate_suspect: "Possible duplicate", amount_mismatch: "Amount mismatch" };
const NO_HEAD = "none";
/** Days listed before "Show earlier days". */
const DAYS_SHOWN = 4;
/** Above this many days the chart shows months instead. */
const MAX_DAY_BARS = 62;

const amount = (r: { total_amount: string }) => Number(r.total_amount ?? 0);
const age = (h: number) => (h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`);
const fmtDate = (d: string, o: Intl.DateTimeFormatOptions) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { ...o, timeZone: "UTC" });
const shortDate = (d: string) => fmtDate(d, { day: "numeric", month: "short" });
const istDay = (iso: string) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date(iso));
const span = (from: string, to: string) => (from === to ? shortDate(from) : `${shortDate(from)} to ${shortDate(to)}`);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const fmtMonth = (m: string) => fmtDate(`${m}-01`, { month: "short", year: "numeric" });
/** What a chart bar covers: a day, or a month for long ranges. */
const barOf = (range: DateRange) => (daysBetween(range.from, range.to).length > MAX_DAY_BARS ? (d: string) => d.slice(0, 7) : (d: string) => d);
const barLabel = (k: string) => (k.length === 7 ? fmtMonth(k) : shortDate(k));
const headKey = (r: Row) => r.head_id ?? NO_HEAD;
const headName = (r: Row) => r.expense_heads?.name ?? "No head";

export default async function DashboardPage(props: PageProps<"/dashboard">) {
  await requireRole("accounts", "admin");
  const sp = await props.searchParams;
  const str = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : undefined);
  const today = istToday();
  const range = resolveRange(today, str("range"), str("from"), str("to"));
  const prev = previousRange(range);
  // "Custom" stays selected (showing the date pickers) even before valid dates are applied.
  const shownKey: RangeKey = str("range") === "custom" ? "custom" : range.key;

  const supabase = await createSupabaseServerClient();
  const { data: misc } = await supabase.from("expense_heads").select("id").eq("code", "MISC").maybeSingle();

  const [rows, suspenseRaw, pendingQ, flaggedQ, miscQ] = await Promise.all([
    fetchAll<Row>((a, b) => supabase.from("vouchers")
      .select("id, type, voucher_no, voucher_date, total_amount, vendor_name_raw, suspense_id, head_id, vendors(name), expense_heads(name)")
      .eq("status", "approved").in("type", SPEND_TYPES).gte("voucher_date", prev.from < range.from ? prev.from : range.from).lte("voucher_date", range.to)
      .order("id").range(a, b).overrideTypes<Row[], { merge: false }>()),
    // Approved suspense vouchers and the approved purchases settling them (all time).
    fetchAll<SuspenseRow>((a, b) => supabase.from("vouchers")
      .select("id, type, voucher_no, voucher_date, total_amount, vendor_name_raw, suspense_id, suspense_returned, suspense_closed_at").eq("status", "approved")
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
  ]);

  const cur = rows.filter((r) => r.voucher_date >= range.from && r.voucher_date <= range.to);
  const before = rows.filter((r) => r.voucher_date >= prev.from && r.voucher_date <= prev.to);

  // A chart bar was tapped: the tiles (and the vouchers behind them) cover only that day or month.
  const bar = barOf(range);
  const picked = daysBetween(range.from, range.to).some((d) => bar(d) === str("day")) ? str("day") : undefined;
  const tileRows = picked ? cur.filter((r) => bar(r.voucher_date) === picked) : cur;

  // A tile was tapped: that head's vouchers for the chosen dates.
  const head = str("head");
  if (head) return <HeadVouchers rows={tileRows.filter((r) => headKey(r) === head)} range={range} picked={picked} />;

  const suspense = suspenseRaw.map((r) => ({ ...r, closedOn: r.suspense_closed_at ? istDay(r.suspense_closed_at) : null }));
  const book = dayBook(cur, suspense, range.from, range.to);
  const expense = (kind?: Entry["kind"]) => sum(book.filter((e) => !kind || e.kind === kind), (e) => e.expense);
  const cash = (kind: Entry["kind"]) => sum(book.filter((e) => e.kind === kind), (e) => e.cash);
  const total = expense();
  const totalPrev = sum(before, amount);
  const topUps = sum(book, (e) => e.topUp);

  // Open suspense (all time): each unclosed suspense voucher's cash not yet covered by approved bills.
  const billed = new Map<string, number>();
  for (const r of suspense) if (r.suspense_id) billed.set(r.suspense_id, (billed.get(r.suspense_id) ?? 0) + amount(r));
  const suspenseOpen = sum(suspense.filter((r) => r.type === "suspense_voucher" && !r.suspense_closed_at), (r) => Math.max(0, amount(r) - (billed.get(r.id) ?? 0)));

  const pending = pendingQ.data ?? [];
  const flagged = [...(flaggedQ.data ?? []), ...(miscQ.data ?? [])].filter((v, i, a) => a.findIndex((w) => w.id === v.id) === i);

  const singleDay = range.from === range.to;
  const days = [...new Set(book.map((e) => e.date))].sort().reverse().map((date) => ({
    date, entries: book.filter((e) => e.date === date).sort((a, b) => a.row.voucher_no.localeCompare(b.row.voucher_no)),
  }));
  const rangeId = `${range.from}:${range.to}`; // new dates reset which days are open

  const heads = [...new Map(tileRows.map((r) => [headKey(r), headName(r)]))].map(([key, name]) => {
    const mine = tileRows.filter((r) => headKey(r) === key);
    return { key, name, count: mine.length, cur: sum(mine, amount), prev: sum(before.filter((r) => headKey(r) === key), amount) };
  }).sort((a, b) => b.cur - a.cur);

  return (
    // Wider than the other pages on a computer, so the day book and the tiles sit side by side.
    <div className="flex flex-col gap-4 lg:relative lg:left-1/2 lg:w-[min(64rem,calc(100vw-3rem))] lg:-translate-x-1/2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">Dashboard</h1>
        <div className="flex items-center gap-3">
          <LiveRefresh tables={["vouchers"]} />
          <a href={`/api/export?from=${range.from}&to=${range.to}`} className="rounded-xl border border-zinc-300 px-3 py-1.5 text-sm font-medium dark:border-zinc-700">
            Export to Excel
          </a>
        </div>
      </div>

      {pending.length > 0 ? (
        <Link href="/review" className="flex items-baseline justify-between gap-3 rounded-xl bg-amber-100 px-4 py-3 font-semibold text-amber-900 hover:bg-amber-200 dark:bg-amber-950 dark:text-amber-200 dark:hover:bg-amber-900">
          <span>
            {plural(pending.length, "voucher")} to approve · {formatINR(sum(pending, amount))}
            <span className="block text-xs font-normal">Not counted below until approved · oldest {age(hoursSince(pending[0].created_at))}</span>
          </span>
          <span className="shrink-0">Review →</span>
        </Link>
      ) : <p className="text-sm text-zinc-500">Nothing to approve ✓</p>}

      <div className="flex flex-wrap items-center gap-2">
        <div className="flex w-full max-w-md rounded-full bg-zinc-100 p-1 dark:bg-zinc-800">
          {RANGES.map((r) => (
            <Link key={r} href={r === "custom" ? `/dashboard?range=custom&from=${range.from}&to=${range.to}` : `/dashboard?range=${r}`}
              className={`flex-1 whitespace-nowrap rounded-full px-1 py-1.5 text-center text-sm ${shownKey === r ? "bg-emerald-700 font-medium text-white shadow-sm" : "text-zinc-600 dark:text-zinc-400"}`}>
              {RANGE_LABELS[r]}
            </Link>
          ))}
        </div>
        {shownKey === "custom" && (
          <form className="flex flex-wrap items-center gap-2">
            <input type="hidden" name="range" value="custom" />
            <input type="date" name="from" defaultValue={range.from} className={`${fieldClass} w-auto py-1.5 text-sm`} aria-label="From" />
            <span className="text-zinc-400">–</span>
            <input type="date" name="to" defaultValue={range.to} className={`${fieldClass} w-auto py-1.5 text-sm`} aria-label="To" />
            <button className="rounded-full bg-emerald-700 px-3 py-1.5 text-sm text-white">Apply</button>
          </form>
        )}
      </div>

      <div className="grid items-start gap-4 lg:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-4">
          <section className={cardClass}>
            <p className="text-sm text-zinc-500">Expense, {span(range.from, range.to)}</p>
            <p className="text-4xl font-semibold tabular-nums">{formatINR(total)}</p>
            <p className="mt-1 text-sm text-zinc-500">
              {totalPrev ? <><Change cur={total} prev={totalPrev} /> vs {prev.label} ({formatINR(totalPrev)})</> : `Nothing spent ${prev.label}`}
            </p>
            <div className="mt-3 flex flex-col gap-1 border-t border-zinc-200 pt-2 dark:border-zinc-800">
              <Part label="Purchases" value={expense("purchase")} always />
              <Part label="Salary advances" value={expense("advance")} />
            </div>
            <div className="mt-3 flex flex-col gap-1 border-t border-zinc-200 pt-2 dark:border-zinc-800">
              <p className="flex items-baseline justify-between gap-3 font-semibold">
                Cash out <span className="text-xl tabular-nums">{formatINR(sum(book, (e) => e.cash))}</span>
              </p>
              <Part label="Purchases paid directly" value={cash("purchase") - topUps} always />
              <Part label="Salary advances" value={cash("advance")} />
              <Part label="Suspense cash given" value={cash("given")} />
              <Part label="Paid above suspense cash" value={topUps} />
              <Part label="Suspense cash returned" value={cash("returned")} />
            </div>
            {suspenseOpen > 0 && (
              <p className="mt-3 border-t border-zinc-200 pt-2 text-sm text-zinc-500 dark:border-zinc-800">
                All suspense cash still out: <span className="font-medium text-zinc-900 dark:text-zinc-100">{formatINR(suspenseOpen)}</span>
              </p>
            )}
          </section>

          <section className={cardClass}>
            <h2 className="mb-2 font-semibold">Day book</h2>
            {!days.length ? <p className="text-sm text-zinc-500">No approved vouchers {singleDay ? "for this day" : "in these dates"}.</p> : (
              <div className="flex flex-col gap-2">
                {days.slice(0, DAYS_SHOWN).map((d, i) => <Day key={`${rangeId}:${d.date}`} {...d} today={today} open={i === 0} />)}
                {days.length > DAYS_SHOWN && (
                  <details key={rangeId} className="group/more">
                    <summary className="cursor-pointer list-none rounded-xl border border-zinc-300 py-2.5 text-center text-sm font-medium dark:border-zinc-700 [&::-webkit-details-marker]:hidden">
                      <span className="group-open/more:hidden">Show {plural(days.length - DAYS_SHOWN, "earlier day")}</span>
                      <span className="hidden group-open/more:inline">Hide earlier days</span>
                    </summary>
                    <div className="mt-2 flex flex-col gap-2">
                      {days.slice(DAYS_SHOWN).map((d) => <Day key={d.date} {...d} today={today} open={false} />)}
                    </div>
                  </details>
                )}
              </div>
            )}
          </section>
        </div>

        <div className="flex min-w-0 flex-col gap-4">
          {!singleDay && total > 0 && <SpendBars rows={cur} range={range} today={today} picked={picked} />}

          <section className={cardClass}>
            <div className="mb-3 flex items-baseline justify-between gap-3">
              <h2 className="font-semibold">
                By head{picked && <span className="font-normal text-zinc-500"> · {barLabel(picked)}, {formatINR(sum(tileRows, amount))}</span>}
              </h2>
              {picked && <Link href={dashboardHref(range)} scroll={false} className="shrink-0 text-sm font-medium text-emerald-700 dark:text-emerald-400">Show all dates</Link>}
            </div>
            {!heads.length ? <p className="text-sm text-zinc-500">No approved expense {picked ? `for ${barLabel(picked)}` : singleDay ? "for this day" : "in these dates"}.</p> : (
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {heads.map((h) => (
                  <Link key={h.key} href={dashboardHref(range, { head: h.key, day: picked })}
                    className="flex min-w-0 flex-col rounded-xl border border-zinc-200 p-3 hover:border-emerald-700 dark:border-zinc-800 dark:hover:border-emerald-500">
                    <span className="text-sm text-zinc-500">{h.name}</span>
                    <span className="text-lg font-semibold tabular-nums">{formatINR(h.cur)}</span>
                    {!picked && <span className="text-sm"><Change cur={h.cur} prev={h.prev} /></span>}
                    <span className="mt-auto pt-1 text-sm font-medium text-emerald-700 dark:text-emerald-400">{plural(h.count, "voucher")} →</span>
                  </Link>
                ))}
              </div>
            )}
            {heads.length > 0 && !picked && (
              <p className="mt-3 text-xs text-zinc-500">
                Compared with {prev.label} ({span(prev.from, prev.to)}). ⚠ = up 50% or more and at least ₹5,000.
              </p>
            )}
          </section>

          {flagged.length > 0 && (
            <section className={cardClass}>
              <h2 className="mb-2 font-semibold">⚠ Flagged</h2>
              <ul className="divide-y divide-zinc-200 text-sm dark:divide-zinc-800">
                {flagged.map((v) => (
                  <li key={v.id}>
                    <Link href={`/review/${v.id}`} className="flex items-center justify-between gap-3 py-2 hover:underline">
                      <span className="min-w-0">
                        <span className="block truncate font-medium">{v.voucher_no} · {v.vendor_name_raw ?? "No name"}</span>
                        <span className="block text-xs text-zinc-500">{v.flags.map((f) => FLAG_LABELS[f]).filter(Boolean).join(", ") || "Miscellaneous over ₹2,000"}</span>
                      </span>
                      <span className="shrink-0 tabular-nums">{formatINR(v.total_amount)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}

/** One line of a breakdown; zero lines are left out unless `always`. */
function Part({ label, value, always }: { label: string; value: number; always?: boolean }) {
  if (!value && !always) return null;
  return (
    <p className="flex items-baseline justify-between gap-3 text-sm">
      <span className="text-zinc-500">{label}</span>
      <span className="tabular-nums">{formatINR(value)}</span>
    </p>
  );
}

/** A day of the day book: expense, cash out and its vouchers. Tap to open or close. */
function Day({ date, entries, today, open }: { date: string; entries: Entry[]; today: string; open: boolean }) {
  const weekday = date === today ? "Today" : fmtDate(date, { weekday: "short" });
  return (
    <details open={open}>
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-xl bg-zinc-100 px-3 py-2 dark:bg-zinc-800 [&::-webkit-details-marker]:hidden">
        <span>
          <span className="block font-semibold">{weekday}, {shortDate(date)}</span>
          <span className="block text-xs text-zinc-500 dark:text-zinc-400">{plural(new Set(entries.map((e) => e.row.id)).size, "voucher")}</span>
        </span>
        <span className="text-right tabular-nums">
          <span className="block font-semibold">{formatINR(sum(entries, (e) => e.expense))}</span>
          <span className="block text-xs text-zinc-500 dark:text-zinc-400">Cash out {formatINR(sum(entries, (e) => e.cash))}</span>
        </span>
      </summary>
      <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
        {entries.map((e) => {
          const name = (("vendors" in e.row && e.row.vendors?.name) || e.row.vendor_name_raw) ?? "No name";
          const what = e.kind === "given" ? "Cash given" : e.kind === "returned" ? "Cash returned" : e.kind === "purchase" && "head_id" in e.row ? headName(e.row) : "";
          return (
            <li key={`${e.kind}:${e.row.id}`}>
              <Link href={`/review/${e.row.id}`} className="flex items-baseline justify-between gap-3 px-1 py-2.5 hover:bg-zinc-50 dark:hover:bg-zinc-900">
                <span className="min-w-0">
                  <span className="block truncate font-medium">{name}</span>
                  <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-zinc-500">
                    <TypeChip type={e.row.type} /> {what}
                    {e.fromSuspense && <span>{e.topUp > 0 ? `Paid from suspense cash + ${formatINR(e.topUp)} extra` : "Paid from suspense cash"}</span>}
                  </span>
                </span>
                <span className="shrink-0 font-medium tabular-nums">{formatINR(e.expense || e.cash)}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </details>
  );
}

/** Expense per day (per month for long ranges). Hover a bar for its amount; tap it to show only that day in the tiles, tap again to clear. */
function SpendBars({ rows, range, today, picked }: { rows: Row[]; range: DateRange; today: string; picked?: string }) {
  const all = daysBetween(range.from, range.to);
  const monthly = all.length > MAX_DAY_BARS;
  const bucket = barOf(range);
  const label = barLabel;
  const totals = new Map<string, number>([...new Set(all.map(bucket))].map((k) => [k, 0]));
  for (const r of rows) totals.set(bucket(r.voucher_date), (totals.get(bucket(r.voucher_date)) ?? 0) + amount(r));
  const bars = [...totals];
  const [topKey, top] = bars.reduce((a, b) => (b[1] > a[1] ? b : a));
  return (
    <section className={cardClass}>
      <h2 className="font-semibold">Expense by {monthly ? "month" : "day"}</h2>
      <p className="mb-6 text-xs text-zinc-500">Tap a bar to see that {monthly ? "month" : "day"} in the tiles below.</p>
      <div className="flex h-28 items-end gap-0.5 border-b border-zinc-300 dark:border-zinc-700">
        {bars.map(([k, value], i) => (
          <Link key={k} href={dashboardHref(range, { day: k === picked ? undefined : k })} scroll={false} prefetch={false} aria-current={k === picked || undefined}
            aria-label={`${label(k)}: ${formatINR(value)}`} className="group relative flex h-full max-w-16 flex-1 items-end outline-none">
            <span style={{ height: value ? `${Math.max(2, (value / top) * 100)}%` : 0 }}
              className={`block w-full rounded-t group-hover:bg-emerald-800 group-focus:bg-emerald-800 dark:group-hover:bg-emerald-300 dark:group-focus:bg-emerald-300 ${k === (picked ?? bucket(today)) ? "bg-emerald-700 dark:bg-emerald-400" : "bg-emerald-300 dark:bg-emerald-700"}`} />
            <span className={`pointer-events-none absolute bottom-full z-10 mb-1 hidden whitespace-nowrap rounded bg-zinc-900 px-2 py-1 text-xs text-white group-hover:block group-focus:block dark:bg-zinc-100 dark:text-zinc-900 ${i >= bars.length / 2 ? "right-0" : "left-0"}`}>
              {label(k)}: {formatINR(value)}
            </span>
          </Link>
        ))}
      </div>
      <p className="mt-1 flex justify-between gap-2 text-xs text-zinc-500">
        <span>{label(bars[0][0])}</span>
        <span>Highest: {label(topKey)}, {formatINR(top)}</span>
        <span>{label(bars[bars.length - 1][0])}</span>
      </p>
    </section>
  );
}

/** A head's approved vouchers for the chosen dates (from a tile). */
function HeadVouchers({ rows, range, picked }: { rows: Row[]; range: DateRange; picked?: string }) {
  const list = [...rows].sort((a, b) => b.voucher_date.localeCompare(a.voucher_date) || b.voucher_no.localeCompare(a.voucher_no));
  return (
    <>
      <div>
        <Link href={dashboardHref(range, { day: picked })} className="text-sm text-zinc-500">← Dashboard</Link>
        <h1 className="mt-1 text-2xl font-semibold">{rows[0] ? headName(rows[0]) : "No vouchers"}</h1>
        <p className="text-sm text-zinc-500">
          {picked ? barLabel(picked) : `${range.key === "custom" ? "" : `${RANGE_LABELS[range.key]}, `}${span(range.from, range.to)}`} · {plural(rows.length, "voucher")}
        </p>
      </div>
      {list.length > 0 && (
        <section className={cardClass}>
          <p className="flex items-baseline justify-between gap-3 pb-2">Total <span className="text-xl font-semibold tabular-nums">{formatINR(sum(rows, amount))}</span></p>
          <ul className="divide-y divide-zinc-200 border-t border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
            {list.map((v) => (
              <li key={v.id}>
                <Link href={`/review/${v.id}`} className="flex items-baseline justify-between gap-3 py-2.5 hover:bg-zinc-50 dark:hover:bg-zinc-900">
                  <span className="min-w-0">
                    <span className="block truncate font-medium">{v.vendors?.name ?? v.vendor_name_raw ?? "No name"}</span>
                    <span className="block text-xs text-zinc-500">{shortDate(v.voucher_date)} · {v.voucher_no}</span>
                  </span>
                  <span className="shrink-0 font-medium tabular-nums">{formatINR(v.total_amount)}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

function Change({ cur, prev }: { cur: number; prev: number }) {
  if (!prev) return <span className="text-zinc-500">{cur ? "None before" : "—"}</span>;
  const pct = Math.round(((cur - prev) / prev) * 100);
  const unusual = pct >= 50 && cur - prev >= 5000;
  const tone = unusual ? "rounded-full bg-amber-100 px-2 font-medium text-amber-900 dark:bg-amber-900/50 dark:text-amber-200"
    : pct > 0 ? "text-red-700 dark:text-red-400" : pct < 0 ? "text-emerald-700 dark:text-emerald-400" : "text-zinc-500";
  return (
    <span className={tone} title={unusual ? "Unusual rise" : pct > 0 ? "Spent more" : pct < 0 ? "Spent less" : undefined}>
      {unusual && "⚠ "}{pct === 0 ? "No change" : `${pct > 0 ? "▲" : "▼"} ${Math.abs(pct)}%`}
    </span>
  );
}

function dashboardHref(range: DateRange, { head, day }: { head?: string; day?: string } = {}): string {
  const q = new URLSearchParams({ range: range.key });
  if (range.key === "custom") { q.set("from", range.from); q.set("to", range.to); }
  if (day) q.set("day", day);
  if (head) q.set("head", head);
  return `/dashboard?${q}`;
}
