"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { formatINR } from "@/lib/money";
import { fieldClass, labelClass } from "@/lib/ui";
import { closeSuspense } from "@/app/(app)/review/actions";

/** "Close suspense": asks for the closing date and records what the bills didn't cover as cash returned that day. */
export function CloseSuspenseButton({ id, returned, minDate, today }: { id: string; returned: number; minDate: string; today: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState(today);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  function close(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    start(async () => {
      const r = await closeSuspense(id, date, note);
      if (!r.ok) setError(r.message);
      else router.refresh();
    });
  }

  if (!open) {
    return (
      <button type="button" onClick={() => { setDate(today); setOpen(true); }} className="mt-3 block rounded-xl border border-zinc-300 px-4 py-2.5 text-sm font-medium dark:border-zinc-700">
        {returned > 0 ? `Close · ${formatINR(returned)} cash returned` : "Close suspense"}
      </button>
    );
  }
  return (
    <form onSubmit={close} className="mt-3 flex flex-col gap-3 rounded-xl border border-zinc-300 p-3 dark:border-zinc-700">
      <p className="text-sm">
        {returned > 0 ? `${formatINR(returned)} will be recorded as cash returned on this date.` : "Bills cover the full amount."}
      </p>
      <label className="flex flex-col gap-1">
        <span className={labelClass}>Closing date</span>
        <input type="date" required min={minDate} max={today} value={date} onChange={(e) => setDate(e.target.value)} className={fieldClass} />
      </label>
      <label className="flex flex-col gap-1">
        <span className={labelClass}>Note (optional)</span>
        <input value={note} onChange={(e) => setNote(e.target.value)} className={fieldClass} />
      </label>
      {error && <p className="text-sm text-red-700 dark:text-red-400">{error}</p>}
      <div className="flex gap-2">
        <button disabled={pending} className="rounded-xl bg-emerald-700 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50">
          {pending ? "Closing…" : "Close suspense"}
        </button>
        <button type="button" disabled={pending} onClick={() => setOpen(false)} className="rounded-xl border border-zinc-300 px-4 py-2.5 text-sm font-medium disabled:opacity-50 dark:border-zinc-700">
          Cancel
        </button>
      </div>
    </form>
  );
}
