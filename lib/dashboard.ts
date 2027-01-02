/** Pure helpers for the owner dashboard (spec §9). Dates are IST calendar days as YYYY-MM-DD. */

/** Voucher types that count as spend: purchase vouchers (including those settling a suspense
 *  voucher), salary advances and legacy petty cash. Suspense vouchers are cash out with bills to follow, shown as
 *  "suspense outstanding" instead, so nothing is counted twice. */
export const SPEND_TYPES = ["petty_cash_expense", "purchase_bill", "staff_advance"] as const;

export const RANGES = ["today", "week", "month", "custom"] as const;
export type RangeKey = (typeof RANGES)[number];
export type DateRange = { key: RangeKey; from: string; to: string; label: string };

const toDate = (d: string) => new Date(`${d}T00:00:00Z`);
const fmt = (d: Date) => d.toISOString().slice(0, 10);

export function addDays(day: string, n: number): string {
  const d = toDate(day);
  d.setUTCDate(d.getUTCDate() + n);
  return fmt(d);
}

export function monthStart(day: string): string {
  return `${day.slice(0, 8)}01`;
}

/** Days from `from` to `to`, inclusive. */
export function daysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to && out.length < 400; d = addDays(d, 1)) out.push(d);
  return out;
}

export function resolveRange(today: string, key: string | undefined, from?: string, to?: string): DateRange {
  const iso = /^\d{4}-\d{2}-\d{2}$/;
  switch (key) {
    case "week": {
      const dow = (toDate(today).getUTCDay() + 6) % 7; // Monday = 0
      return { key, from: addDays(today, -dow), to: today, label: "This week" };
    }
    case "month":
      return { key, from: monthStart(today), to: today, label: "This month" };
    case "custom":
      if (from && to && iso.test(from) && iso.test(to) && from <= to && daysBetween(from, to).length <= 366) {
        return { key, from, to, label: `${from} → ${to}` };
      }
      break;
  }
  return { key: "today", from: today, to: today, label: "Today" };
}

/** The period to compare a range against: the same days last month or last week, otherwise the same
 *  number of days immediately before. */
export function previousRange(range: DateRange): { from: string; to: string; label: string } {
  if (range.key === "month") return { ...sameDaysLastMonth(range.to), label: "same days last month" };
  if (range.key === "week") return { from: addDays(range.from, -7), to: addDays(range.to, -7), label: "same days last week" };
  const len = daysBetween(range.from, range.to).length;
  const label = range.key === "today" ? "yesterday" : `previous ${len} day${len === 1 ? "" : "s"}`;
  return { from: addDays(range.from, -len), to: addDays(range.from, -1), label };
}


/** Percent change from `prev` to `cur`, or null when there's nothing to compare with. */
export function pctChange(cur: number, prev: number): number | null {
  return prev ? Math.round(((cur - prev) / prev) * 100) : null;
}

/** Same days last month for a month-to-date comparison (1st → same day, capped at month end). */
export function sameDaysLastMonth(today: string): { from: string; to: string } {
  const lastMonthEnd = addDays(monthStart(today), -1);
  const from = monthStart(lastMonthEnd);
  const sameDay = `${from.slice(0, 8)}${today.slice(8)}`;
  return { from, to: sameDay < lastMonthEnd ? sameDay : lastMonthEnd };
}

/** Sums `value(row)` by `key(row)`, largest first. */
export function totalsBy<T>(rows: T[], key: (r: T) => string, value: (r: T) => number): { label: string; value: number }[] {
  const m = new Map<string, number>();
  for (const r of rows) m.set(key(r), (m.get(key(r)) ?? 0) + value(r));
  return [...m.entries()].map(([label, v]) => ({ label, value: Math.round(v * 100) / 100 })).sort((a, b) => b.value - a.value);
}

export function sum<T>(rows: T[], value: (r: T) => number): number {
  return Math.round(rows.reduce((a, r) => a + value(r), 0) * 100) / 100;
}

/** Whole hours since `iso` (for "oldest pending" ages). */
export function hoursSince(iso: string, now = Date.now()): number {
  return Math.max(0, Math.floor((now - new Date(iso).getTime()) / 3_600_000));
}

type SuspenseRow = { id: string; type: string; voucher_date: string; total_amount: string; suspense_id: string | null };

/** Extra cash paid when bills exceed the suspense cash given (₹300 given, ₹320 bill → ₹20), dated on
 *  the bill that went over. Takes approved suspense vouchers and approved purchases settling them. */
export function suspenseTopUps(rows: SuspenseRow[]): { id: string; date: string; amount: number }[] {
  const left = new Map(rows.filter((r) => r.type === "suspense_voucher").map((r) => [r.id, Number(r.total_amount)]));
  const bills = rows.filter((r) => r.suspense_id && left.has(r.suspense_id))
    .sort((a, b) => a.voucher_date.localeCompare(b.voucher_date) || a.id.localeCompare(b.id));
  const out: { id: string; date: string; amount: number }[] = [];
  for (const b of bills) {
    const before = left.get(b.suspense_id!)!;
    const over = Number(b.total_amount) - Math.max(0, before);
    left.set(b.suspense_id!, before - Number(b.total_amount));
    if (over > 0) out.push({ id: b.id, date: b.voucher_date, amount: Math.round(over * 100) / 100 });
  }
  return out;
}

export type BookKind = "purchase" | "advance" | "given" | "returned";
/** One line of the day book. `expense` and `cash` are what it adds to that day's totals. */
export type BookEntry<S, V> = { kind: BookKind; date: string; expense: number; cash: number; topUp: number; fromSuspense: boolean } & (
  | { kind: "purchase" | "advance"; row: S }
  | { kind: "given" | "returned"; row: V }
);

/**
 * Day book for approved vouchers. Cash is counted once, when it moves: purchases and advances paid directly,
 * suspense cash when given, and only the part of a settling bill above that cash; unspent suspense cash comes
 * back on the day the voucher is closed. `closedOn` is that day (IST).
 */
export function dayBook<
  S extends { id: string; type: string; voucher_date: string; total_amount: string; suspense_id: string | null },
  V extends SuspenseRow & { suspense_returned: string | null; closedOn: string | null },
>(spend: S[], suspense: V[], from: string, to: string): BookEntry<S, V>[] {
  const inRange = (d: string) => d >= from && d <= to;
  const topUps = new Map(suspenseTopUps(suspense).map((t) => [t.id, t.amount]));
  const out: BookEntry<S, V>[] = [];
  for (const row of spend) {
    if (!inRange(row.voucher_date)) continue;
    const expense = Number(row.total_amount);
    const fromSuspense = !!row.suspense_id;
    const topUp = fromSuspense ? topUps.get(row.id) ?? 0 : 0;
    out.push({ kind: row.type === "staff_advance" ? "advance" : "purchase", date: row.voucher_date, expense, cash: fromSuspense ? topUp : expense, topUp, fromSuspense, row });
  }
  for (const row of suspense) {
    if (row.type !== "suspense_voucher") continue;
    const base = { expense: 0, topUp: 0, fromSuspense: false, row };
    if (inRange(row.voucher_date)) out.push({ ...base, kind: "given", date: row.voucher_date, cash: Number(row.total_amount) });
    const back = Number(row.suspense_returned ?? 0);
    if (row.closedOn && back > 0 && inRange(row.closedOn)) out.push({ ...base, kind: "returned", date: row.closedOn, cash: -back });
  }
  return out;
}
