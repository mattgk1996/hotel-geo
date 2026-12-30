"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { FormMessage } from "@/components/pin-input";
import { compressImage } from "@/lib/compress-image";
import { fieldClass, labelClass } from "@/lib/ui";
import { MAX_PAGES, PAYMENT_MODES, PAYMENT_MODE_LABELS } from "@/lib/vouchers";
import { payAdvance, uploadAdvancePage } from "@/app/(app)/review/actions";

type Page = { blob: Blob; width: number; height: number; url: string };

/** Records payment of an approved salary advance: signed voucher photo, date and payment mode. */
export function PayAdvanceForm({ id, today, uploaded }: { id: string; today: string; uploaded: number }) {
  const router = useRouter();
  const [pages, setPages] = useState<Page[]>([]);
  const [sent, setSent] = useState(0); // of `pages`, already uploaded (after a partial failure)
  const [f, setF] = useState({ paidOn: today, paymentMode: "cash", upiReference: "", chequeNumber: "", chequeDate: "", chequeBank: "" });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Pages stored before this form was opened; fixed so a refresh mid-upload can't shift page numbers.
  const [before] = useState(uploaded);
  const camera = useRef<HTMLInputElement>(null);
  const gallery = useRef<HTMLInputElement>(null);
  const total = before + pages.length;
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((s) => ({ ...s, [k]: e.target.value }));

  const pagesRef = useRef(pages);
  useEffect(() => {
    pagesRef.current = pages;
  }, [pages]);
  useEffect(() => () => pagesRef.current.forEach((p) => URL.revokeObjectURL(p.url)), []);

  async function add(files: FileList | null) {
    if (!files?.length) return;
    setError(null);
    setBusy("Preparing photo…");
    try {
      const made: Page[] = [];
      for (const file of [...files].slice(0, MAX_PAGES - total)) {
        const c = await compressImage(file);
        made.push({ ...c, url: URL.createObjectURL(c.blob) });
      }
      setPages((p) => [...p, ...made]);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't read that photo.");
    } finally {
      setBusy(null);
      if (camera.current) camera.current.value = "";
      if (gallery.current) gallery.current.value = "";
    }
  }

  async function pay() {
    setError(null);
    if (!total) return setError("Add a photo of the signed voucher first.");
    try {
      for (let i = sent; i < pages.length; i++) {
        setBusy(`Uploading photo ${i + 1} of ${pages.length}…`);
        const fd = new FormData();
        fd.set("voucherId", id);
        fd.set("pageNo", String(MAX_PAGES + before + i + 1));
        fd.set("file", new File([pages[i].blob], `voucher-${i + 1}.jpg`, { type: "image/jpeg" }));
        fd.set("width", String(pages[i].width));
        fd.set("height", String(pages[i].height));
        const up = await uploadAdvancePage(fd);
        if (!up.ok) return setError(up.message);
        setSent(i + 1);
      }
      setBusy("Saving payment…");
      const r = await payAdvance({ ...f, id });
      if (!r.ok) return setError(r.message);
      router.refresh();
    } catch {
      setError("Network problem. Check your connection and try again.");
    } finally {
      setBusy(null);
    }
  }

  const input = (k: keyof typeof f, label: string, type = "text") => (
    <label className="flex flex-col gap-1">
      <span className={labelClass}>{label}</span>
      <input type={type} value={f[k]} onChange={set(k)} max={k === "paidOn" ? today : undefined} className={fieldClass} />
    </label>
  );

  return (
    <div className="mt-4 flex flex-col gap-3">
      <p className={labelClass}>Signed voucher photo ({total}/{MAX_PAGES})</p>
      {pages.length > 0 && (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {pages.map((p, i) => (
            <div key={p.url} className="relative">
              {/* eslint-disable-next-line @next/next/no-img-element -- local preview */}
              <img src={p.url} alt={`Signed voucher ${before + i + 1}`} className="aspect-[3/4] w-full rounded-xl border border-zinc-200 object-cover dark:border-zinc-800" />
              {i >= sent && !busy && (
                <button type="button" onClick={() => { URL.revokeObjectURL(p.url); setPages((ps) => ps.filter((x) => x !== p)); }}
                  className="absolute inset-x-1 bottom-1 rounded-lg bg-black/60 py-1 text-xs text-white">
                  Remove
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      {total < MAX_PAGES && (
        <div className="grid grid-cols-2 gap-2">
          <button type="button" disabled={!!busy} onClick={() => camera.current?.click()} className="h-12 rounded-xl bg-zinc-900 font-semibold text-white disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900">
            📷 {total ? "Add page" : "Take photo"}
          </button>
          <button type="button" disabled={!!busy} onClick={() => gallery.current?.click()} className="h-12 rounded-xl border border-zinc-300 disabled:opacity-50 dark:border-zinc-700">
            From gallery
          </button>
        </div>
      )}
      <input ref={camera} type="file" accept="image/*" capture="environment" hidden onChange={(e) => add(e.target.files)} />
      <input ref={gallery} type="file" accept="image/*" multiple hidden onChange={(e) => add(e.target.files)} />

      <div className="grid gap-3 sm:grid-cols-2">
        {input("paidOn", "Paid on", "date")}
        <label className="flex flex-col gap-1">
          <span className={labelClass}>Payment mode</span>
          <select value={f.paymentMode} onChange={set("paymentMode")} className={fieldClass}>
            {PAYMENT_MODES.filter((m) => m !== "vendor_credit").map((m) => <option key={m} value={m}>{PAYMENT_MODE_LABELS[m]}</option>)}
          </select>
        </label>
        {f.paymentMode === "upi" && input("upiReference", "UPI reference")}
        {f.paymentMode === "cheque" && <>{input("chequeNumber", "Cheque number")}{input("chequeDate", "Cheque date", "date")}{input("chequeBank", "Bank")}</>}
      </div>

      {error && <FormMessage state={{ ok: false, message: error }} />}
      <button type="button" disabled={!!busy} onClick={pay} className="h-12 rounded-xl bg-emerald-700 font-semibold text-white disabled:opacity-50">
        {busy ?? "Mark as paid"}
      </button>
    </div>
  );
}
