# Hotel Geo Vouchers — notes for Claude Code

Spec: `docs/stage-a-spec.md` (Stage A). Build order is spec §11; **milestones 1–7 are done**.
Next.js-specific agent rules: @AGENTS.md (this is Next.js 16 with Cache Components — read
`node_modules/next/dist/docs/` before using unfamiliar APIs).

## Status & next steps (updated 2027-01-02 — keep this current)
- **Done:** hosted DB is current through migration 14 (11 to 14 applied and verified through the connector, 30 Dec and 2 Jan;
  earlier ones pasted in the SQL Editor). Run new migrations there *before* pushing code that needs them. Admin renamed Matthew, PIN reset. Purchase → approve → dashboard tested OK.
- Supabase Free pauses after ~7 days idle (it did once; logins then fail). Owner uses it daily, so
  no keep-alive (owner declined — don't build one). If it pauses, Restore in the dashboard.
- Claude can query the hosted DB through the Supabase connector (project `mwnzlxsbylkkzgqcznvr`) when it's
  attached. Verify a migration there before calling it applied; ask before any write.
- If the admin PIN is lost: set `auth.users.encrypted_password = extensions.crypt('<pin>', extensions.gen_salt('bf'))`
  for `admin@staff.hotelgeo.app` and `staff.pin_derived = false` (+ clear lockout); next login re-derives it.

Next — **go-live 1 Jan 2027** (real-world testing 30–31 Dec; schema checked OK on 30 Dec):
1. Owner: add real vendors and staff logins; test as FO, Accounts and Admin; decide on backups.
2. **Real data is in the hosted DB since 30 Dec: never bulk-clear vouchers.** The owner confirmed the vouchers added by
   the `accounts` login are real. The `admin` login's 7 test vouchers were deleted on 30 Dec (audit rows kept; 6 orphan
   photos remain in storage). Delete anything further only by voucher number, with the owner's explicit go-ahead.
   January numbers start at HG-2701-0001.
3. AI bill reading is built (2 Jan 2027) but off until the owner adds `ANTHROPIC_API_KEY` in Vercel (Production) and redeploys.
   It hasn't been tried on real bills yet.
4. Deferred by the owner until after go-live: duplicate detection, PWA install, offline drafts.

## Working preferences (owner)
- Commit and push directly to `main`; no feature branches or PRs.
- Keep usage low: concise replies, no extra verification passes (mock servers, browser runs);
  lint + typecheck + build is enough unless asked.
- Don't write new tests unless asked; keep the existing suite passing (`npm test`).

## Stack
- Next.js 16 (App Router, `cacheComponents: true`), TypeScript, Tailwind v4 — mobile-first.
- Supabase: Postgres + RLS, private Storage bucket `voucher-images`, Auth (PIN login).
- Vercel Hobby, auto-deploys from GitHub `main`; preview deploys on pull requests.

## Commands
```bash
npm install            # install deps (Node >= 20.9; developed on Node 22)
npm run dev            # http://localhost:3000 — needs .env.local (copy .env.example)
npm test               # Vitest: unit tests + DB tests (migrations + seed run in PGlite, no Docker)
npm run lint           # ESLint
npm run typecheck      # next typegen && tsc --noEmit
npm run build          # production build (what Vercel runs)
```
Before committing: `npm run lint && npm run typecheck && npm test && npm run build`.

## Deploy
- Push/merge to `main` → Vercel builds and deploys production automatically. PRs get preview URLs.
- `NEXT_PUBLIC_*` vars are inlined at **build** time: after changing them in Vercel, redeploy.
- Health check: `GET /api/health` → 200 `{status:"connected",...}` or 503 with the reason.

## Database
- Migrations: `supabase/migrations/*.sql` (timestamp-prefixed, applied in filename order). Never
  edit a migration that has been applied to the hosted project — add a new file instead.
- Seed: `supabase/seed.sql` (idempotent): departments, the §6 expense heads, admin staff row.
- Apply to the hosted project: paste each migration, then the seed, into Supabase → SQL Editor.
  (Alternative with the CLI: `npx supabase link --project-ref <ref>` then `npx supabase db push`.)
- Tests stub only what Supabase provides (`auth.users`, `auth.uid()`, `storage.buckets`, roles)
  in `tests/db/supabase-stubs.sql`. If a migration references more Supabase internals, extend it.
- RLS is on for every table, with role policies in migration 3 (`tests/db/rls.test.ts` acts as each
  role). Helpers: `current_staff_id()`, `current_staff_role()`, `is_accounts_or_admin()`, `is_admin()`.
  Tests assert every table has RLS on and a policy — keep it that way; add RLS tests with new policies.
- `guard_voucher_write` trigger enforces what RLS can't: staff can't touch review/flag/Tally fields,
  staff transitions are only draft→submitted and queried→submitted (submitted stays submitted when corrected), only admin can void.
- `public.app_health()` is the only anon-callable function.
- Money columns are `numeric(12,2)`; display with `formatINR` from `lib/money.ts` (₹1,23,456.00).
- Voucher numbers `HG-YYMM-NNNN` (IST month) are assigned by a trigger; don't set them in app code.
- Every voucher insert/update is written to `audit_log` by trigger (changed fields only).

## Auth (milestone 2)
- Login identity: `<username>@staff.hotelgeo.app` in Supabase Auth. The Supabase password is
  **not** the PIN: it is `derivePassword(authUserId, pin, PIN_PEPPER)` (`lib/auth/pin.ts`), so PINs
  can't be brute-forced against Supabase with the public key. All PIN checks go through
  `lib/auth/login-core.ts` (pure, unit-tested), which enforces 5 tries → 15-minute lock via the
  `register_failed_pin` / `reset_failed_pins` SQL functions (service role only).
- `staff.pin_derived = false` means the password is still the raw PIN (e.g. the admin created in
  the dashboard); the next successful login upgrades it.
- Sessions end 12 h after the PIN was entered (`amr` timestamp; `lib/auth/session-age.ts`),
  enforced in `proxy.ts` (Next 16's renamed middleware) and `getCurrentStaff()`.
- Every page/action/route calls `requireStaff()` or `requireRole(...)` from `lib/auth/session.ts`;
  `proxy.ts` only redirects logged-out users. Nav per role lives in `lib/auth/roles.ts`.
- Clients (`lib/supabase/server.ts`): `createSupabaseServerClient()` = the logged-in user (RLS);
  `createSupabaseAdminClient()` = service role, only for auth admin calls and lockout counters.
- Cache Components: session reads must sit under a `<Suspense>` (the `(app)` layout has one).
  `createSupabaseServerClient()` calls `connection()` first so it never runs during prerendering.

## Capture (milestone 3)
- `components/voucher-form.tsx` (client): type, photos (camera/gallery, retake, max 4), and manual
  fields incl. expense head. Photos are compressed in the browser (`lib/compress-image.ts`, ~1600px JPEG).
  Next keeps visited pages alive (React Activity): the form resets itself in a `useLayoutEffect` cleanup after
  a successful save of a new voucher, so New voucher doesn't reopen the last one. Watch for this in other forms.
- Actions in `app/(app)/vouchers/actions.ts`: `saveVoucher` (create draft / update own draft or
  queried, or FO's own submitted), `uploadVoucherPage` (one page per call; `serverActions.bodySizeLimit` is 2mb),
  `submitVoucher` (needs photo unless `collection`, amount > 0, head).
- Storage objects are `voucher-images/<voucher_id>/p<n>-<sha12>.jpg`; storage RLS (migration 5)
  mirrors voucher access. Photos are shown via 10-minute signed URLs.

## Bill reading (milestone 4)
- On purchase vouchers, adding, retaking or removing a new photo posts all the form's new photos to `POST /api/read-bill`
  (`lib/extract.ts`, Claude Haiku 5.5, structured output). It fills the form and saves nothing; staff check and submit. It is a route,
  not a Server Action, because actions queue and a slow reading would hold up Save. Photos already uploaded to a draft aren't re-read.
- `applyBill` (`lib/bill.ts`) never replaces what someone typed. Unclear fields show "Not clear, please check"; an unclear name that
  isn't in the vendor master is left blank, because typed names join the master on submit.
- Head: the vendor's default (or only) head first, then the model's suggestion. No `ANTHROPIC_API_KEY` = the feature is hidden.
- `ai_extractions` stays unused: reading happens before a voucher exists.

## Review, masters, dashboard (milestones 5–7)
- **Roles (owner, Dec 2026):** `staff` is shown as **FO** — adds vouchers, sees only their own. **Accounts** —
  review/approve, vendors, dashboard + export, all vouchers; no masters, no void. **Admin** — everything,
  incl. masters (`/admin`) and void. `canReview(role)` in `lib/auth/roles.ts`; home: admin → dashboard,
  accounts → review, FO → vouchers. The DB already matches (masters writes `is_admin()`, vendors/vouchers
  `is_accounts_or_admin()`, guard: only admin voids), so no migration was needed.
- Review decisions: approve (submitted→approved), query/reject (note required), save edits, void
  (approved→void). Head changes insert `head_corrections`; trigger `learn_vendor_head` sets the
  vendor default after 3. Vendor is linked by exact name or GSTIN match (`lib/gstin.ts` checks checksum).
- **Edit trail** (`components/voucher-history.tsx`, on the voucher and review pages): who, when and old → new per field, from
  `audit_log`. A new voucher column needs an entry in its `FIELDS`. FO see "Accounts / Admin" for reviewers (RLS hides staff rows).
- **FO corrections after submitting** (owner, 2 Jan 2027; migration 12): FO can edit the details (not photos) of their own voucher
  until it's approved. Saves and review decisions carry the loaded `updated_at`; if the row has changed since, they are refused.
- **Approved vouchers** (owner, 2 Jan 2027): only Admin can edit them, on the review page ("Save changes"); they stay approved and
  must stay complete. Enforced in `reviewVoucher`, not in the DB. Editing a closed suspense voucher, or a bill against one,
  recalculates `suspense_returned` (`lib/suspense.ts`). A suspense voucher with bills, or closed, can't change type.
- Cash floats were removed at the owner's request (migration 9 drops `cash_floats`, `float_topups`,
  `vouchers.float_id` and the balance triggers). Don't reintroduce them.
- Dashboard (`/dashboard`, accounts+admin; owner chose this layout from mockups, Jan 2027): "to approve" line, one date
  range (default **today**) driving everything, **expense** and **cash out** each with a line-by-line breakdown, **day book**
  (vouchers per day, `<details>`), expense-by-day bars (hidden for one day, months past 62 days), **tiles by head** → `?head=`
  lists that head's vouchers for the range; tapping a bar (`?day=`) limits the tiles to it; flags at the end. All totals come from `dayBook()` in `lib/dashboard.ts`.
  Expense = approved `SPEND_TYPES`. Cash is counted once, when it moves: direct purchases and advances + suspense given +
  the part of settling bills above it (`suspenseTopUps`, bill date) − suspense returned (close date).
  Compared with `previousRange` (week/month: same days of the last one). Live via Realtime (`components/live-refresh.tsx`).
- Masters live under `/admin` (staff, departments, heads); vendors at `/vendors` (accounts+admin).
- No Home screen (owner): `/home` redirects via `homeFor(role)`.
- **Vouchers** (`/vouchers`, nav "Vouchers") is the voucher search: text (voucher no / vendor / invoice no),
  dates, status, type, head, department; accounts+admin get All / My vouchers tabs (All hides others' drafts),
  staff only see their own. "Needs your reply" (own queried) shows when no filter is set. Max 200 rows.
- Collections are out of this app (owner: separate project). The `collections` table stays in the DB but
  has no UI, nav, dashboard use or export sheet. Don't re-add.
- Shared form bits: `components/action-form.tsx` (useActionState wrapper), `lib/form.ts`, `lib/ui.ts`.

## Voucher types (owner update, Nov 2026)
- **Expense management only** (owner, Dec 2026): new vouchers are **Purchase voucher (`purchase_bill`)**,
  **Suspense voucher (`suspense_voucher`)** or **Salary advance voucher (`staff_advance`)** — `CAPTURE_TYPES` in `lib/vouchers.ts`. No sales or income:
  income heads are hidden from forms and the heads master. Other enum values are legacy only.
- Purchase vouchers pick the vendor from the vendor master (or "Not in list" free text). The head is picked
  first and only that head's vendors are listed (owner, 2 Jan 2027; `vendorsForHead`): `vendor_heads()` (migration 14) derives a
  vendor's heads from its submitted/approved purchases plus its default head; a vendor with none yet shows under every head. To use
  a vendor under a new head, type its name once. A typed name joins the vendor master once the voucher is submitted (any role; owner,
  2 Jan 2027): trigger `link_typed_vendor` (migration 13) links it, or adds it, ignoring capitals and extra spaces; a name
  that only matches a deactivated vendor stays unlinked. Salary advance and suspense names are never added.
- Suspense vouchers need no photo or head. They're settled by purchase vouchers with `suspense_id`
  pointing back (`/vouchers/new?suspense=<id>`, `lib/suspense.ts`, `components/suspense-panel.tsx`). A new
  purchase can also be tagged from the New voucher form ("Against a suspense voucher", `openSuspenses`:
  submitted/approved with money left; FO sees only their own), or linked, moved or unlinked later wherever the purchase can be
  edited (`suspenseChoices`, `suspenseLinkFields`). The link is fixed once that suspense voucher is closed.
- **Salary advance voucher** (`staff_advance`): just staff name (`vendor_name_raw`), amount, date, payment mode, optional
  photo. The server sets head `STF-ADV` (`SALARY_ADVANCE_HEAD`), which other types don't offer. Normal review; counts as
  expense and cash outflow once approved. The owner dropped an earlier request → approval → pay flow (2 Jan 2027); don't
  re-add. Migration 11's columns, 1–8 page limit and `guard_advance_payment` trigger stay in the DB unused.
- Type colours: purchase = indigo, suspense = pink, salary advance = orange (`components/voucher-type.tsx`: chip, row edge, form button).
  Kept distinct from the status chip colours.
- **Closing a suspense voucher** (migration 10): accounts/admin, once approved and no linked purchase is in
  draft/review → `closeSuspense` sets `suspense_returned` (= amount − approved bills, ≥ 0),
  `suspense_closed_at/by/close_note`. The closer picks the closing date (voucher date to today; earlier days stored as noon IST). Trigger `guard_suspense_close` limits those fields to accounts/admin.
  Closed vouchers can't take new purchases; open suspense excludes them; cash outflow subtracts
  `suspense_returned` on the IST close date.
- **Open suspense vouchers come first** (owner, 2 Jan 2027) on Vouchers and Review when no filter is set: submitted/approved and not
  closed, oldest first, with the cash left after approved bills (`unclosedSuspenses`). They aren't repeated in the list below.
- Dashboard spend = approved purchase (+ legacy petty cash); unsettled suspense shows separately.
- Excel export: `GET /api/export?from&to` (accounts+admin, exceljs) — Vouchers sheet.
- Supabase caps responses at 1000 rows: use `fetchAll` (`lib/supabase/fetch-all.ts`) for bulk reads.

## Conventions
- Times are IST (`APP_TIMEZONE=Asia/Kolkata`); store `timestamptz`, compute dates in IST.
- Secrets: `SUPABASE_SERVICE_ROLE_KEY`, `PIN_PEPPER` and `ANTHROPIC_API_KEY` are server-only — never prefix with
  `NEXT_PUBLIC_`, never import them in client components. This repo is **public**: never commit
  `.env*` files (only `.env.example`).
- Vision LLM access goes through one module, `lib/extract.ts`.
