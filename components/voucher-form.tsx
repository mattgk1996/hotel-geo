"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { FormMessage } from "@/components/pin-input";
import { ReloadButton } from "@/components/reload-button";
import { compressImage } from "@/lib/compress-image";
import { formatINR } from "@/lib/money";
import {
  MAX_PAGES,
  PAYMENT_MODES,
  PAYMENT_MODE_LABELS,
  SALARY_ADVANCE_HEAD,
  EXPENSE_TYPES,
  VOUCHER_TYPE_LABELS,
  headDirectionFor,
  headRequired,
  photoRequired,
  type VoucherType,
} from "@/lib/vouchers";
import { saveVoucher, submitVoucher, uploadVoucherPage } from "@/app/(app)/vouchers/actions";
import { typePicked } from "@/components/voucher-type";
import type { VoucherInput } from "@/lib/voucher-fields";
import { vendorsForHead } from "@/lib/vendor-heads";
import { applyBill, type BillField, type BillReading, type BillValues } from "@/lib/bill";

export type HeadOption = { id: string; code: string; name: string; group_name: string; direction: "in" | "out" };
export type DeptOption = { id: string; name: string };
/** `head_ids`: the heads it is listed under (none yet = every head). */
export type VendorOption = { id: string; name: string; default_head_id: string | null; head_ids?: string[] };
/** The suspense voucher a new purchase voucher settles. */
export type SuspenseContext = { id: string; voucherNo: string; amount: number; settled: number; party?: string };
export type Fields = Omit<VoucherInput, "id">;

type NewPage = { key: string; blob: Blob; width: number; height: number; url: string };

const field = "w-full rounded-xl border border-zinc-300 bg-transparent px-3 py-2.5 dark:border-zinc-700";
const label = "text-sm text-zinc-500";

export function VoucherForm({
  voucherId,
  initial,
  existingPhotos = [],
  heads,
  departments,
  vendors,
  suspense,
  openSuspense = [],
  queried = false,
  submittedVersion,
  billReading = false,
}: {
  voucherId?: string;
  initial: Fields;
  existingPhotos?: string[];
  heads: HeadOption[];
  /** Shown only to accounts/admin, who may file for any department. */
  departments?: DeptOption[];
  vendors: VendorOption[];
  suspense?: SuspenseContext;
  /** Suspense vouchers this purchase can be tagged to. */
  openSuspense?: SuspenseContext[];
  queried?: boolean;
  /** `updated_at` of a submitted voucher being corrected: details only, no photos, and it stays submitted. */
  submittedVersion?: string;
  /** Bill reading is set up: photos of a purchase fill in the details. */
  billReading?: boolean;
}) {
  const router = useRouter();
  const [id, setId] = useState(voucherId);
  const [f, setF] = useState<Fields>(initial);
  const [pages, setPages] = useState<NewPage[]>([]);
  const [uploadedCount, setUploadedCount] = useState(0); // new pages already uploaded (after a partial failure)
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const correcting = submittedVersion !== undefined;
  // The version these fields came from. Kept in state: a background refresh must not make old fields look current.
  const [version, setVersion] = useState(submittedVersion);
  const [stale, setStale] = useState(false);
  const [savedNote, setSavedNote] = useState(false);
  // "Not in list": vendor typed by hand instead of picked from the master.
  const [otherVendor, setOtherVendor] = useState(!initial.vendorId && !!initial.vendorName);
  // Reading the bill from its photos. `auto` holds the values filled in automatically, so typed ones are never replaced.
  const [auto, setAuto] = useState<BillValues>({});
  const [reading, setReading] = useState(false);
  const [readResult, setReadResult] = useState<{ ok: boolean; message: string; unsure: BillField[] } | null>(null);
  const readRequest = useRef<AbortController | null>(null);
  const latest = useRef({ f, auto });
  useEffect(() => {
    latest.current = { f, auto };
  }, [f, auto]);
  useEffect(() => () => readRequest.current?.abort(), []);
  const cameraRef = useRef<HTMLInputElement>(null);
  const galleryRef = useRef<HTMLInputElement>(null);
  const retakeIndex = useRef<number | null>(null);

  // Free preview URLs when the form goes away.
  const pagesRef = useRef(pages);
  useEffect(() => {
    pagesRef.current = pages;
  }, [pages]);
  useEffect(() => () => pagesRef.current.forEach((p) => URL.revokeObjectURL(p.url)), []);

  // Next keeps visited pages alive (React Activity), so "New voucher" would still hold the voucher
  // just saved. After a successful save of a new voucher, start fresh once this page is hidden.
  const resetOnHide = useRef(false);
  useLayoutEffect(() => () => {
    if (!resetOnHide.current || voucherId) return;
    resetOnHide.current = false;
    pagesRef.current.forEach((p) => URL.revokeObjectURL(p.url));
    setId(undefined);
    setF(initial);
    setPages([]);
    setUploadedCount(0);
    setError(null);
    setOtherVendor(false);
    setAuto({});
    setReadResult(null);
  }, [initial, voucherId]);

  const type = f.type as VoucherType;
  const direction = headDirectionFor(type);
  const fittingHeads = heads.filter((h) => h.direction === direction && (h.code !== SALARY_ADVANCE_HEAD || h.id === f.headId));
  const groups = [...new Set(fittingHeads.map((h) => h.group_name))];
  const totalPages = existingPhotos.length + pages.length;
  const set = (k: keyof Fields) => (e: { target: { value: string } }) => setF((s) => ({ ...s, [k]: e.target.value }));

  const linked = !!suspense; // started from a suspense voucher: fixed
  const canTag = !linked && type === "purchase_bill" && openSuspense.length > 0;
  const tagged = canTag ? openSuspense.find((s) => s.id === f.suspenseId) : undefined;

  function tagSuspense(value: string) {
    const s = openSuspense.find((x) => x.id === value);
    // The cash left is only a stand-in until the bill's own amount is read.
    if (s && !f.amount) setAuto((a) => ({ ...a, amount: String(Math.round((s.amount - s.settled) * 100) / 100) }));
    setF((prev) => ({
      ...prev,
      suspenseId: s?.id ?? "",
      amount: s && !prev.amount ? String(Math.round((s.amount - s.settled) * 100) / 100) : prev.amount,
    }));
  }
  const advance = type === "staff_advance";
  const pickVendor = !advance && type !== "suspense_voucher" && direction === "out";

  function changeType(next: VoucherType) {
    if (next !== "purchase_bill") stopReading();
    const swapName = next !== type && (next === "staff_advance" || advance); // a staff name isn't a vendor name
    if (swapName) setOtherVendor(false);
    setF((s) => {
      const keepHead = !swapName && headRequired(next) && heads.find((h) => h.id === s.headId)?.direction === headDirectionFor(next);
      const keepVendor = !swapName && next !== "suspense_voucher" && headDirectionFor(next) === "out";
      return {
        ...s,
        type: next,
        suspenseId: next === "purchase_bill" ? s.suspenseId : "",
        headId: keepHead ? s.headId : "",
        vendorId: keepVendor ? s.vendorId : "",
        vendorName: swapName ? "" : s.vendorName,
      };
    });
  }

  function chooseHead(headId: string) {
    setF((s) => {
      // A picked vendor that isn't under the new head is cleared; a typed name stays.
      const drop = !!s.vendorId && !vendorsForHead(vendors, headId).some((v) => v.id === s.vendorId);
      return { ...s, headId, ...(drop ? { vendorId: "", vendorName: "" } : {}) };
    });
  }

  function chooseVendor(value: string) {
    if (value === "__other") {
      setOtherVendor(true);
      setF((s) => ({ ...s, vendorId: "", vendorName: "" }));
      return;
    }
    setOtherVendor(false);
    const v = vendors.find((x) => x.id === value);
    setF((s) => ({
      ...s,
      vendorId: v?.id ?? "",
      vendorName: v?.name ?? "",
    }));
  }

  function stopReading() {
    readRequest.current?.abort();
    readRequest.current = null;
    setReading(false);
  }

  function fillFrom(read: BillValues) {
    const { f: form, auto: before } = latest.current;
    const next = applyBill(form, initial, before, read);
    setF(next.form);
    setAuto(next.auto);
    if (next.form.vendorId !== form.vendorId || next.form.vendorName !== form.vendorName) {
      setOtherVendor(!next.form.vendorId && !!next.form.vendorName);
    }
  }

  /** Reads the new photos and fills in whatever hasn't been entered by hand. Saving doesn't wait for it. */
  async function readBill(from: NewPage[]) {
    if (!billReading || type !== "purchase_bill") return;
    stopReading();
    setReadResult(null);
    if (!from.length) return fillFrom({}); // no photo left: drop what was read from it
    const request = new AbortController();
    readRequest.current = request;
    setReading(true);
    try {
      const fd = new FormData();
      from.forEach((p, i) => fd.append("page", new File([p.blob], `page-${i + 1}.jpg`, { type: "image/jpeg" })));
      const res = await fetch("/api/read-bill", { method: "POST", body: fd, signal: request.signal });
      const body = (await res.json()) as BillReading & { message?: string };
      if (request.signal.aborted) return;
      fillFrom(res.ok ? body.values : {});
      if (!res.ok) return setReadResult({ ok: false, message: body.message ?? "Couldn't read the photo.", unsure: [] });
      const any = Object.keys(body.values).length > 0;
      setReadResult({
        ok: any,
        message: `${any ? "Filled in from the photo. Check it against the bill." : "Nothing could be read from the photo."}${body.note ? ` ${body.note}` : ""}`,
        unsure: body.unsure,
      });
    } catch {
      if (request.signal.aborted) return;
      fillFrom({});
      setReadResult({ ok: false, message: "Couldn't read the photo. Fill in the details yourself, or try again.", unsure: [] });
    } finally {
      if (readRequest.current === request) stopReading();
    }
  }

  async function addFiles(files: FileList | null) {
    if (!files?.length) return;
    setError(null);
    setBusy("Preparing photo…");
    try {
      const at = retakeIndex.current;
      retakeIndex.current = null;
      const room = MAX_PAGES - totalPages + (at !== null ? 1 : 0);
      const picked = [...files].slice(0, room);
      const made: NewPage[] = [];
      for (const file of picked) {
        const c = await compressImage(file);
        made.push({ ...c, key: crypto.randomUUID(), url: URL.createObjectURL(c.blob) });
      }
      const ps = pagesRef.current;
      if (at !== null) URL.revokeObjectURL(ps[at].url);
      const next = at === null ? [...ps, ...made] : [...ps.slice(0, at), ...made, ...ps.slice(at + 1)];
      setPages(next);
      void readBill(next);
      if (files.length > picked.length) setError(`Only ${MAX_PAGES} pages per voucher.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't read that photo.");
    } finally {
      setBusy(null);
      if (cameraRef.current) cameraRef.current.value = "";
      if (galleryRef.current) galleryRef.current.value = "";
    }
  }

  function removePage(i: number) {
    URL.revokeObjectURL(pages[i].url);
    const next = pages.filter((_, j) => j !== i);
    setPages(next);
    void readBill(next);
  }

  /** Saves corrections to a voucher that is already submitted. */
  async function saveCorrection() {
    setError(null);
    setSavedNote(false);
    setBusy("Saving…");
    try {
      const r = await saveVoucher({ ...f, id, updatedAt: version });
      if (!r.ok) {
        setStale(!!r.stale);
        return setError(r.message);
      }
      setVersion(r.updatedAt);
      setSavedNote(true);
      router.refresh();
    } catch {
      setError("Network problem. Check your connection and try again — nothing is lost.");
    } finally {
      setBusy(null);
    }
  }

  async function save(submit: boolean) {
    setError(null);
    if (submit && photoRequired(type) && totalPages === 0) {
      setError("Take a photo of the voucher first.");
      return;
    }
    if (submit && advance && !f.vendorName.trim()) {
      setError("Enter the staff member's name.");
      return;
    }
    stopReading(); // what is on screen now is what gets saved
    try {
      setBusy("Saving…");
      const saved = await saveVoucher({ ...f, id });
      if (!saved.ok) return setError(saved.message);
      setId(saved.id);

      for (let i = uploadedCount; i < pages.length; i++) {
        setBusy(`Uploading photo ${i + 1} of ${pages.length}…`);
        const p = pages[i];
        const fd = new FormData();
        fd.set("voucherId", saved.id);
        fd.set("pageNo", String(existingPhotos.length + i + 1));
        fd.set("file", new File([p.blob], `page-${i + 1}.jpg`, { type: "image/jpeg" }));
        fd.set("width", String(p.width));
        fd.set("height", String(p.height));
        const up = await uploadVoucherPage(fd);
        if (!up.ok) return setError(`${up.message} Your details are saved as a draft — try again.`);
        setUploadedCount(i + 1);
      }

      if (submit) {
        setBusy("Submitting…");
        const sub = await submitVoucher(saved.id);
        if (!sub.ok) return setError(sub.message);
      }
      resetOnHide.current = true;
      router.push(`/vouchers/${saved.id}`);
    } catch {
      setError("Network problem. Check your connection and try again — nothing is lost.");
    } finally {
      setBusy(null);
    }
  }

  /** A label that says so when its value wasn't clear in the photo and hasn't been changed since. */
  const check = (k: BillField, text: string) => (
    <span className={label}>
      {text}
      {readResult?.unsure.includes(k) && auto[k] && auto[k] === f[k] && (
        <span className="ml-2 rounded-md bg-amber-100 px-1.5 py-0.5 text-xs font-medium text-amber-900 dark:bg-amber-950 dark:text-amber-200">Not clear, please check</span>
      )}
    </span>
  );

  return (
    <div className="flex flex-col gap-5">
      {correcting && (
        <p className="rounded-xl bg-zinc-100 p-3 text-sm dark:bg-zinc-900">
          Submitted. You can still correct the details until it&apos;s approved. Changes show in the edit trail.
        </p>
      )}
      {/* Type */}
      {suspense && (
        <p className="rounded-xl bg-sky-50 p-3 text-sm text-sky-900 dark:bg-sky-950 dark:text-sky-200">
          Settling suspense voucher <span className="font-semibold">{suspense.voucherNo}</span> ·{" "}
          {formatINR(suspense.amount)} given, {formatINR(suspense.settled)} already settled,{" "}
          <span className="font-semibold">{formatINR(suspense.amount - suspense.settled)}</span> left.
        </p>
      )}
      {!linked && !(voucherId && f.suspenseId) && (
        <fieldset className="flex flex-col gap-2">
          <legend className={label}>Voucher</legend>
          <div className="mt-1 grid grid-cols-2 gap-2 sm:grid-cols-3">
            {EXPENSE_TYPES.map((t) => (
              <button key={t} type="button" onClick={() => changeType(t)} className={t === type ? `rounded-xl border px-3 py-2.5 text-left text-sm ${typePicked(t)}` : chip(false, "text-sm")}>
                {VOUCHER_TYPE_LABELS[t]}
                <span className="block text-xs font-normal text-zinc-500">
                  {t === "purchase_bill" ? "Bill from a vendor" : t === "staff_advance" ? "Advance paid to a staff member" : "Cash given out; bills come later"}
                </span>
              </button>
            ))}
          </div>
        </fieldset>
      )}

      {canTag && (
        <label className="flex flex-col gap-1">
          <span className={label}>Against a suspense voucher (optional)</span>
          <select value={f.suspenseId ?? ""} onChange={(e) => tagSuspense(e.target.value)} className={field}>
            <option value="">None — a normal purchase</option>
            {openSuspense.map((s) => (
              <option key={s.id} value={s.id}>
                {s.voucherNo}{s.party ? ` · ${s.party}` : ""} · {formatINR(s.amount - s.settled)} left
              </option>
            ))}
          </select>
          {tagged && (
            <span className="text-sm text-sky-800 dark:text-sky-300">
              Settles {tagged.voucherNo}: {formatINR(tagged.amount)} given, {formatINR(tagged.settled)} already billed,{" "}
              {formatINR(tagged.amount - tagged.settled)} left.
            </span>
          )}
        </label>
      )}

      {/* Photos */}
      <section>
        <p className={label}>
          Photos ({totalPages}/{MAX_PAGES}){!photoRequired(type) && " — optional"}
        </p>
        {totalPages > 0 && (
          <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {existingPhotos.map((src, i) => (
              // eslint-disable-next-line @next/next/no-img-element -- short-lived signed URL
              <img key={src} src={src} alt={`Page ${i + 1}`} className="aspect-[3/4] w-full rounded-xl border border-zinc-200 object-cover dark:border-zinc-800" />
            ))}
            {pages.map((p, i) => (
              <div key={p.key} className="relative">
                {/* eslint-disable-next-line @next/next/no-img-element -- local preview */}
                <img src={p.url} alt={`Page ${existingPhotos.length + i + 1}`} className="aspect-[3/4] w-full rounded-xl border border-zinc-200 object-cover dark:border-zinc-800" />
                {i >= uploadedCount && (
                  <div className="absolute inset-x-1 bottom-1 flex gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        retakeIndex.current = i;
                        cameraRef.current?.click();
                      }}
                      className="flex-1 rounded-lg bg-black/60 py-1 text-xs text-white"
                    >
                      Retake
                    </button>
                    <button type="button" onClick={() => removePage(i)} className="flex-1 rounded-lg bg-black/60 py-1 text-xs text-white">
                      Remove
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
        {!correcting && totalPages < MAX_PAGES && (
          <div className="mt-2 grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => cameraRef.current?.click()}
              className="h-14 rounded-xl bg-zinc-900 font-semibold text-white dark:bg-zinc-100 dark:text-zinc-900"
            >
              📷 {totalPages ? "Add page" : "Take photo"}
            </button>
            <button type="button" onClick={() => galleryRef.current?.click()} className="h-14 rounded-xl border border-zinc-300 dark:border-zinc-700">
              From gallery
            </button>
          </div>
        )}
        <input ref={cameraRef} type="file" accept="image/*" capture="environment" hidden onChange={(e) => addFiles(e.target.files)} />
        <input ref={galleryRef} type="file" accept="image/*" multiple hidden onChange={(e) => addFiles(e.target.files)} />
      </section>

      {billReading && type === "purchase_bill" && pages.length > 0 && (reading || readResult || uploadedCount === 0) && (
        <div role="status" className={`flex items-center justify-between gap-3 rounded-xl p-3 text-sm ${readResult?.ok ? "bg-emerald-50 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-100" : "bg-zinc-100 dark:bg-zinc-900"}`}>
          <span>{reading ? "Reading the bill… You can carry on filling in the details." : readResult?.message ?? "The details can be filled in from the photo."}</span>
          {!reading && (
            <button type="button" disabled={!!busy} onClick={() => readBill(pages)} className="shrink-0 font-semibold underline disabled:opacity-50">
              {readResult ? "Read again" : "Read the bill"}
            </button>
          )}
        </div>
      )}

      {/* Details */}
      <section className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1">
          {check("amount", "Amount (₹)")}
          <input inputMode="decimal" value={f.amount} onChange={set("amount")} placeholder="0.00" className={`${field} text-lg tabular-nums`} />
        </label>
        <label className="flex flex-col gap-1">
          {check("voucherDate", "Date")}
          <input type="date" value={f.voucherDate} onChange={set("voucherDate")} className={field} />
        </label>
        {headRequired(type) && <label className="flex flex-col gap-1 sm:col-span-2">
          {check("headId", direction === "in" ? "Income head" : "Expense head")}
          <select value={f.headId} onChange={(e) => chooseHead(e.target.value)} className={field}>
            <option value="">— Pick a head —</option>
            {groups.map((g) => (
              <optgroup key={g} label={g}>
                {fittingHeads.filter((h) => h.group_name === g).map((h) => (
                  <option key={h.id} value={h.id}>{h.name}</option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>}
        {pickVendor ? (
          <label className="flex flex-col gap-1">
            {check("vendorName", "Vendor")}
            <select value={otherVendor ? "__other" : f.vendorId} onChange={(e) => chooseVendor(e.target.value)} disabled={!f.headId && !f.vendorId && !otherVendor} className={`${field} disabled:opacity-60`}>
              <option value="">{f.headId ? "— Pick a vendor —" : "— Pick the expense head first —"}</option>
              {vendorsForHead(vendors, f.headId, f.vendorId).map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
              <option value="__other">Not in list…</option>
            </select>
            {otherVendor && (
              <>
                <input value={f.vendorName} onChange={set("vendorName")} placeholder="Vendor name" className={`${field} mt-1`} />
                {type === "purchase_bill" && <span className="text-xs text-zinc-500">Listed under this expense head once you submit.</span>}
              </>
            )}
          </label>
        ) : (
          <label className="flex flex-col gap-1">
            <span className={label}>{advance ? "Staff name" : direction === "in" ? "Received from (optional)" : "Paid to"}</span>
            <input value={f.vendorName} onChange={set("vendorName")} className={field} />
          </label>
        )}
        {!advance && (type === "purchase_bill" || type === "vendor_payment") && (
          <label className="flex flex-col gap-1">
            {check("invoiceNumber", "Invoice / bill number")}
            <input value={f.invoiceNumber} onChange={set("invoiceNumber")} className={field} />
          </label>
        )}
        <label className="flex flex-col gap-1">
          {check("paymentMode", "Payment mode")}
          <select value={f.paymentMode} onChange={set("paymentMode")} className={field}>
            <option value="">—</option>
            {PAYMENT_MODES.map((m) => (
              <option key={m} value={m}>{PAYMENT_MODE_LABELS[m]}</option>
            ))}
          </select>
        </label>
        {f.paymentMode === "upi" && (
          <label className="flex flex-col gap-1">
            {check("upiReference", "UPI reference")}
            <input value={f.upiReference} onChange={set("upiReference")} className={field} />
          </label>
        )}
        {f.paymentMode === "cheque" && (
          <>
            <label className="flex flex-col gap-1">
              <span className={label}>Cheque number</span>
              <input inputMode="numeric" value={f.chequeNumber} onChange={set("chequeNumber")} className={field} />
            </label>
            <label className="flex flex-col gap-1">
              <span className={label}>Cheque date</span>
              <input type="date" value={f.chequeDate} onChange={set("chequeDate")} className={field} />
            </label>
            <label className="flex flex-col gap-1">
              <span className={label}>Bank</span>
              <input value={f.chequeBank} onChange={set("chequeBank")} className={field} />
            </label>
          </>
        )}
        {departments && departments.length > 0 && !linked && !tagged && (
          <label className="flex flex-col gap-1">
            <span className={label}>Department</span>
            <select value={f.departmentId} onChange={set("departmentId")} disabled={!!id} className={field}>
              {departments.map((d) => (
                <option key={d.id} value={d.id}>{d.name}</option>
              ))}
            </select>
          </label>
        )}
        <label className="flex flex-col gap-1 sm:col-span-2">
          <span className={label}>{queried ? "Your reply / note" : "Note (optional)"}</span>
          <textarea value={f.staffNote} onChange={set("staffNote")} rows={2} className={field} />
        </label>
      </section>

      {error && <FormMessage state={{ ok: false, message: error }} />}
      {stale && <ReloadButton />}
      {savedNote && !busy && <FormMessage state={{ ok: true, message: "Changes saved." }} />}
      {busy && <p role="status" className="text-sm text-zinc-500">{busy}</p>}

      {correcting ? (
        <button type="button" disabled={!!busy} onClick={saveCorrection} className="h-14 rounded-xl bg-emerald-700 font-semibold text-white disabled:opacity-50">
          Save changes
        </button>
      ) : <div className="grid grid-cols-2 gap-2">
        {!queried && (
          <button type="button" disabled={!!busy} onClick={() => save(false)} className="h-14 rounded-xl border border-zinc-300 font-semibold disabled:opacity-50 dark:border-zinc-700">
            Save draft
          </button>
        )}
        <button
          type="button"
          disabled={!!busy}
          onClick={() => save(true)}
          className={`h-14 rounded-xl bg-emerald-700 font-semibold text-white disabled:opacity-50 ${queried ? "col-span-2" : ""}`}
        >
          {queried ? "Resubmit" : "Submit"}
        </button>
      </div>}
    </div>
  );
}

function chip(active: boolean, extra = "") {
  return `rounded-xl border px-3 py-2.5 text-left ${extra} ${
    active
      ? "border-emerald-700 bg-emerald-50 font-semibold text-emerald-900 dark:bg-emerald-950 dark:text-emerald-100"
      : "border-zinc-300 dark:border-zinc-700"
  }`;
}
