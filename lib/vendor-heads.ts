/** A row of the `vendor_heads()` database function: the heads a vendor is listed under. */
export type VendorHeads = { vendor_id: string; head_ids: string[] };

/**
 * Vendors to offer for an expense head: those used under it before, those with no head yet, and the one already
 * picked. With no head, all of them.
 */
export function vendorsForHead<T extends { id: string; head_ids?: string[] }>(vendors: T[], headId: string, pickedId = ""): T[] {
  return vendors.filter((v) => !headId || v.id === pickedId || !v.head_ids?.length || v.head_ids.includes(headId));
}
