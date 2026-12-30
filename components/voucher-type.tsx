import { VOUCHER_TYPE_LABELS, type VoucherType } from "@/lib/vouchers";

/** One colour per voucher type everywhere: purchase = indigo, suspense = pink, salary advance = orange. None is a status colour. */
const STYLES: Record<string, { chip: string; edge: string; picked: string }> = {
  purchase_bill: {
    chip: "bg-indigo-600 text-white dark:bg-indigo-500",
    edge: "border-l-indigo-600 dark:border-l-indigo-400",
    picked: "border-indigo-600 bg-indigo-50 font-semibold text-indigo-900 dark:border-indigo-400 dark:bg-indigo-950 dark:text-indigo-100",
  },
  suspense_voucher: {
    chip: "bg-pink-700 text-white dark:bg-pink-600",
    edge: "border-l-pink-600 dark:border-l-pink-400",
    picked: "border-pink-600 bg-pink-50 font-semibold text-pink-900 dark:border-pink-400 dark:bg-pink-950 dark:text-pink-100",
  },
  staff_advance: {
    chip: "bg-orange-700 text-white dark:bg-orange-600",
    edge: "border-l-orange-600 dark:border-l-orange-400",
    picked: "border-orange-600 bg-orange-50 font-semibold text-orange-900 dark:border-orange-400 dark:bg-orange-950 dark:text-orange-100",
  },
};
const LEGACY = { chip: "bg-zinc-600 text-white", edge: "border-l-zinc-400", picked: "border-zinc-500 font-semibold" };
const styleFor = (type: string) => STYLES[type] ?? LEGACY;

/** Coloured left edge for a voucher row. */
export const typeEdge = (type: string) => `border-l-4 ${styleFor(type).edge}`;
/** Selected state of the type buttons on the voucher form. */
export const typePicked = (type: string) => styleFor(type).picked;

export function TypeChip({ type }: { type: string }) {
  const label = (VOUCHER_TYPE_LABELS[type as VoucherType] ?? type).replace(/ voucher$/, "");
  return <span className={`rounded px-1.5 py-0.5 text-xs font-medium ${styleFor(type).chip}`}>{label}</span>;
}
