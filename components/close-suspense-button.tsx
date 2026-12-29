"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { formatINR } from "@/lib/money";
import { closeSuspense } from "@/app/(app)/review/actions";

/** "Close suspense": records what the bills didn't cover as cash returned. */
export function CloseSuspenseButton({ id, returned }: { id: string; returned: number }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  function close() {
    const what = returned > 0 ? `${formatINR(returned)} will be recorded as cash returned.` : "Bills cover the full amount.";
    const note = window.prompt(`Close this suspense voucher? ${what}\n\nNote (optional):`, "");
    if (note === null) return;
    setError(null);
    start(async () => {
      const r = await closeSuspense(id, note);
      if (!r.ok) setError(r.message);
      else router.refresh();
    });
  }

  return (
    <div className="mt-3">
      <button disabled={pending} onClick={close} className="rounded-xl border border-zinc-300 px-4 py-2.5 text-sm font-medium disabled:opacity-50 dark:border-zinc-700">
        {pending ? "Closing…" : returned > 0 ? `Close · ${formatINR(returned)} cash returned` : "Close suspense"}
      </button>
      {error && <p className="mt-1 text-sm text-red-700 dark:text-red-400">{error}</p>}
    </div>
  );
}
