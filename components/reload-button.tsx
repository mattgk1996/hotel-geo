"use client";

/** Full reload, so a form kept open on an old version starts again from the latest one. */
export function ReloadButton() {
  return (
    <button type="button" onClick={() => window.location.reload()} className="h-12 rounded-xl border border-zinc-300 font-semibold dark:border-zinc-700">
      Reload
    </button>
  );
}
