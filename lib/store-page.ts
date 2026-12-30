import "server-only";
import { createHash } from "node:crypto";
import type { createSupabaseServerClient } from "@/lib/supabase/server";

type Supabase = Awaited<ReturnType<typeof createSupabaseServerClient>>;
type Result = { ok: true; id: string } | { ok: false; message: string };

const BUCKET = "voucher-images";
const MAX_UPLOAD_BYTES = 1_500_000;

/** Stores one compressed photo as page `pageNo`. Callers check the voucher and page range first; RLS applies. */
export async function storePage(supabase: Supabase, voucherId: string, pageNo: number, formData: FormData): Promise<Result> {
  const file = formData.get("file");
  const width = Number(formData.get("width")) || null;
  const height = Number(formData.get("height")) || null;
  if (!(file instanceof File) || file.type !== "image/jpeg") return { ok: false, message: "Photo must be a JPEG." };
  if (file.size > MAX_UPLOAD_BYTES) return { ok: false, message: "Photo is too large." };

  const { data: taken } = await supabase
    .from("voucher_images")
    .select("id")
    .eq("voucher_id", voucherId)
    .eq("page_no", pageNo)
    .maybeSingle();
  if (taken) return { ok: true, id: voucherId }; // already uploaded (retry after a dropped response)

  const bytes = Buffer.from(await file.arrayBuffer());
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const path = `${voucherId}/p${pageNo}-${sha256.slice(0, 12)}.jpg`;

  const { error: upErr } = await supabase.storage
    .from(BUCKET)
    .upload(path, bytes, { contentType: "image/jpeg", upsert: false });
  // "already exists" = an earlier attempt stored the file but didn't record it; carry on.
  if (upErr && !/exists|duplicate/i.test(upErr.message)) {
    return { ok: false, message: `Upload failed: ${upErr.message}` };
  }

  const { error } = await supabase
    .from("voucher_images")
    .insert({ voucher_id: voucherId, storage_path: path, sha256, width, height, page_no: pageNo });
  if (error) return { ok: false, message: `Couldn't record the photo: ${error.message}` };
  return { ok: true, id: voucherId };
}
