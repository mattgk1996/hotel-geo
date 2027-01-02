import Link from "next/link";
import { requireStaff } from "@/lib/auth/session";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { formatINR } from "@/lib/money";
import { CAPTURE_TYPES, STATUS_LABELS, VOUCHER_TYPE_LABELS, isIsoDate } from "@/lib/vouchers";
import { UUID_RE } from "@/lib/form";
import { unclosedSuspenses } from "@/lib/suspense";
import { fieldClass, labelClass } from "@/lib/ui";
import { VOUCHER_ROW_COLUMNS, VoucherList, type VoucherRow } from "@/components/voucher-list";

const LIMIT = 200;
const STATUSES = ["draft", "submitted", "queried", "approved", "rejected", "void"] as const;

/** Voucher search. Staff see only their own vouchers (RLS); accounts and admin search everyone's, or "Mine". */
export default async function VouchersPage(props: PageProps<"/vouchers">) {
  const staff = await requireStaff();
  const sp = await props.searchParams;
  const one = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string).trim() : "");
  const everyone = staff.role !== "staff";
  const mine = !everyone || one("who") === "mine";

  // PostgREST's or() syntax uses , ( ) and * so they are stripped from free text.
  const q = one("q").replace(/[,()*%\\]/g, " ").trim().slice(0, 60);
  const from = isIsoDate(one("from")) ? one("from") : "";
  const to = isIsoDate(one("to")) ? one("to") : "";
  const status = (STATUSES as readonly string[]).includes(one("status")) ? one("status") : "";
  const type = (CAPTURE_TYPES as readonly string[]).includes(one("type")) ? one("type") : "";
  const head = UUID_RE.test(one("head")) ? one("head") : "";
  const dept = everyone && UUID_RE.test(one("dept")) ? one("dept") : "";
  const filtered = !!(q || from || to || status || type || head || dept);

  const supabase = await createSupabaseServerClient();
  let query = supabase.from("vouchers").select(VOUCHER_ROW_COLUMNS, { count: "exact" });
  if (mine) query = query.eq("created_by", staff.id);
  else query = query.neq("status", "draft"); // other people's drafts aren't submitted yet
  if (q) query = query.or(`voucher_no.ilike.*${q}*,vendor_name_raw.ilike.*${q}*,invoice_number.ilike.*${q}*`);
  if (from) query = query.gte("voucher_date", from);
  if (to) query = query.lte("voucher_date", to);
  if (status) query = query.eq("status", status);
  if (type) query = query.eq("type", type);
  if (head) query = query.eq("head_id", head);
  if (dept) query = query.eq("department_id", dept);

  const [results, heads, depts, queried, openSuspense] = await Promise.all([
    query.order("voucher_date", { ascending: false }).order("created_at", { ascending: false }).limit(LIMIT)
      .overrideTypes<VoucherRow[], { merge: false }>(),
    supabase.from("expense_heads").select("id, name, group_name").eq("active", true).eq("direction", "out").order("sort_order"),
    everyone ? supabase.from("departments").select("id, name").eq("active", true).order("name") : Promise.resolve({ data: [] as { id: string; name: string }[] }),
    filtered ? Promise.resolve({ data: [] as VoucherRow[] })
      : supabase.from("vouchers").select(VOUCHER_ROW_COLUMNS).eq("created_by", staff.id).eq("status", "queried")
          .order("updated_at", { ascending: true }).overrideTypes<VoucherRow[], { merge: false }>(),
    filtered ? Promise.resolve([]) : unclosedSuspenses<VoucherRow>(supabase, VOUCHER_ROW_COLUMNS, mine ? staff.id : undefined),
  ]);

  const rows = results.data ?? [];
  const count = results.count ?? rows.length;
  // Open suspense vouchers have their own section on top, so they aren't repeated in the list below.
  const onTop = new Set(openSuspense.map((r) => r.id));
  const rest = rows.filter((r) => !onTop.has(r.id));
  const groups = [...new Set((heads.data ?? []).map((h) => h.group_name))];
  const tab = (who: "all" | "mine") => {
    const p = new URLSearchParams(Object.entries({ q, from, to, status, type, head, dept }).filter(([, v]) => v));
    if (who === "mine") p.set("who", "mine");
    return `/vouchers${p.size ? `?${p}` : ""}`;
  };

  return (
    <>
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Vouchers</h1>
        <Link href="/vouchers/new" className="rounded-xl bg-emerald-700 px-4 py-2 font-semibold text-white">+ New</Link>
      </div>

      {everyone && (
        <div className="flex w-fit rounded-full bg-zinc-100 p-1 text-sm dark:bg-zinc-800">
          {(["all", "mine"] as const).map((w) => (
            <Link key={w} href={tab(w)}
              className={`rounded-full px-4 py-1 ${(w === "mine") === mine ? "bg-emerald-700 font-medium text-white shadow-sm" : "text-zinc-600 dark:text-zinc-400"}`}>
              {w === "all" ? "All vouchers" : "My vouchers"}
            </Link>
          ))}
        </div>
      )}

      {queried.data && queried.data.length > 0 && (
        <VoucherList title="Needs your reply" rows={queried.data} empty="" showNote />
      )}

      {openSuspense.length > 0 && (
        <VoucherList title={`Open suspense vouchers (${openSuspense.length})`} rows={openSuspense} empty="" showNote />
      )}

      <form className="flex flex-col gap-3">
        {mine && everyone && <input type="hidden" name="who" value="mine" />}
        <div className="flex gap-2">
          <input name="q" defaultValue={q} placeholder="Voucher no, vendor or invoice no" className={fieldClass} aria-label="Search" />
          <button className="shrink-0 rounded-xl bg-emerald-700 px-4 font-semibold text-white">Search</button>
        </div>
        <details open={filtered} className="rounded-2xl border border-zinc-200 p-3 dark:border-zinc-800">
          <summary className="cursor-pointer text-sm font-medium">Filters{filtered && " · on"}</summary>
          <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
            <label className="flex flex-col gap-1"><span className={labelClass}>From</span><input type="date" name="from" defaultValue={from} className={fieldClass} /></label>
            <label className="flex flex-col gap-1"><span className={labelClass}>To</span><input type="date" name="to" defaultValue={to} className={fieldClass} /></label>
            <label className="flex flex-col gap-1"><span className={labelClass}>Status</span>
              <select name="status" defaultValue={status} className={fieldClass}>
                <option value="">Any</option>
                {STATUSES.filter((s) => mine || s !== "draft").map((s) => <option key={s} value={s}>{STATUS_LABELS[s] ?? s}</option>)}
              </select>
            </label>
            <label className="flex flex-col gap-1"><span className={labelClass}>Type</span>
              <select name="type" defaultValue={type} className={fieldClass}>
                <option value="">Any</option>
                {CAPTURE_TYPES.map((t) => <option key={t} value={t}>{VOUCHER_TYPE_LABELS[t]}</option>)}
              </select>
            </label>
            <label className="flex flex-col gap-1"><span className={labelClass}>Head</span>
              <select name="head" defaultValue={head} className={fieldClass}>
                <option value="">Any</option>
                {groups.map((g) => (
                  <optgroup key={g} label={g}>
                    {(heads.data ?? []).filter((h) => h.group_name === g).map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
                  </optgroup>
                ))}
              </select>
            </label>
            {everyone && (
              <label className="flex flex-col gap-1"><span className={labelClass}>Department</span>
                <select name="dept" defaultValue={dept} className={fieldClass}>
                  <option value="">Any</option>
                  {(depts.data ?? []).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                </select>
              </label>
            )}
          </div>
          <div className="mt-3 flex gap-2">
            <button className="rounded-xl bg-emerald-700 px-4 py-2 text-sm font-semibold text-white">Apply</button>
            {filtered && <Link href={mine && everyone ? "/vouchers?who=mine" : "/vouchers"} className="rounded-xl border border-zinc-300 px-4 py-2 text-sm dark:border-zinc-700">Clear</Link>}
          </div>
        </details>
      </form>

      <p className="text-sm text-zinc-500">
        {count} voucher{count === 1 ? "" : "s"}
        {count <= LIMIT ? <> · {formatINR(rows.reduce((a, r) => a + Number(r.total_amount), 0))}</> : <> · showing the latest {LIMIT}; narrow the filters to see the rest</>}
        {onTop.size > 0 && " · including the open suspense vouchers above"}
      </p>
      <VoucherList rows={rest} empty={onTop.size > 0 ? "No other vouchers." : filtered ? "No vouchers match these filters." : mine ? "You haven't created any vouchers yet." : "No vouchers yet."} showNote />
    </>
  );
}
