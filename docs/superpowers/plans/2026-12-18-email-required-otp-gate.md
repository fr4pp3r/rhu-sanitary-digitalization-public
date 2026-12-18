# Email Required + OTP-Gated Application Insert — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make applicant email mandatory and create the `applications` row only after OTP verification, staging pre-verification data in a new `pending_applications` table.

**Architecture:** Two-phase submission. `POST /api/applications` stages the payload + OTP in `pending_applications` (service-role only, RLS deny-by-default) and issues the reference number. `verify-email` checks the OTP, inserts into `applications` + `application_details`, deletes the pending row, and returns the created application so the client can upload files (fixing the existing bug where email-bearing applicants never uploaded files). `resend-otp` targets the pending row.

**Tech Stack:** Vanilla JS + Vercel serverless handlers (CommonJS), Supabase (service-role server client), `node:test` for unit tests, static HTML client.

**Spec:** `docs/superpowers/specs/2026-12-18-email-required-otp-gate-design.md`

## Global Constraints

- No new dependencies; repo stays pure static HTML/JS + serverless functions.
- Serverless handlers use CommonJS `require`; client uses ES modules.
- `pending_applications` gets RLS enabled and **no** policies (only the service-role server client touches it).
- Demo/offline mode (localStorage in `js/db.js`) keeps its single-phase flow; only its verify return value changes.
- Tests run with `node --test tests/` (repo has no test script; use npx-free plain command `node --test tests/`).
- Do not destructively migrate: `applications.otp_hash`/`otp_expires_at`/`email_verified` columns stay; `applications.email` stays nullable in SQL (API enforces required).

## Review Focus

- Applicant abandons staging and returns after OTP expiry → `verify-email` must return 400 expired, `resend-otp` must regenerate or 404 when the pending row was cleaned; the client message must tell them to resubmit. (Both branches are carried over in Tasks 3-4; no DB in unit tests — verify manually against staging.)
- Double verification from two tabs → second verify hits a deleted pending row → must be a clean 404, not a 500 or duplicate insert. (Pinned by Task 3 test.)
- OTP email send failure at submit → pending row exists, response `otp_sent: false`, client points to Resend; submission must not 500. (Pinned by Task 2 response-shape test.)
- Garbage email (`readString` only trims) → API must reject non-email strings before any insert or send. (Pinned by Task 2 format test.)

---

### Task 1: `pending_applications` table in schema

**Files:**
- Modify: `supabase_schema.sql`

**Interfaces:**
- Produces: table `public.pending_applications` with columns `id uuid default gen_random_uuid() primary key`, `reference_number text not null unique`, `email text not null`, `payload jsonb not null`, `otp_hash text check (otp_hash is null or otp_hash ~ '^[0-9a-f]{64}$')`, `otp_expires_at timestamptz not null`, `created_at timestamptz not null default now()`. RLS enabled, no policies.

- [ ] **Step 1: Add the table** next to the other `create table if not exists` blocks (after the `applications` column defaults, before `application_details`), following the file's existing style. Enable RLS on it in the RLS section (`alter table public.pending_applications enable row level security;`) and add **no** policies — the server client uses the service role, which bypasses RLS; anon/staff get nothing.

- [ ] **Step 2: Commit**

```bash
git add supabase_schema.sql
git commit -m "schema: add pending_applications staging table"
```

Note: this repo has no local DB; applying the schema to the Supabase project is a deploy step, not a test step.

### Task 2: `POST /api/applications` stages instead of inserting

**Files:**
- Modify: `api/applications.js`
- Test: `tests/applications-submit.test.mjs` (new)

**Interfaces:**
- Consumes: existing `_lib/otp.js` (`generateOtp`, `hashOtp`, `getOtpExpiryTimestamp`, `buildOtpEmail`), `_lib/notify.js` (`sendEmail`), `_lib/supabase.js` (`getServerClient`, `createReferenceNumber`).
- Produces: response shape `{ data: { reference_number: string, requires_email_verification: true, otp_sent: boolean } }` — no `id` (uploads move post-verify). Pending row shape consumed by Task 3/4: columns `reference_number`, `email`, `payload` (`{applicant_name, contact_info, application_type, fee_amount, fee_category, details}`), `otp_hash`, `otp_expires_at`.

- [ ] **Step 1: Write the failing tests** (stub `res` as `{ status(code){ this.code=code; return this; }, json(p){ this.body=p; } }`; require the handler with `createRequire`; set `process.env.NODE_ENV` untouched — the 400 branches run before any Supabase call, so no env vars are needed):

```js
// missing email → 400
await handler({ method: 'POST', body: { applicant_name: 'A', contact_info: '0917', application_type: 'sanitary_permit_new_renewal', details: {} } }, res, () => {});
assert.equal(res.code, 400);

// invalid email format → 400
await handler({ method: 'POST', body: { applicant_name: 'A', contact_info: '0917', application_type: 'sanitary_permit_new_renewal', email_address: 'not-an-email', details: {} } }, res, () => {});
assert.equal(res.code, 400);
```

- [ ] **Step 2: Run to verify failure** — `node --test tests/applications-submit.test.mjs` → the missing-email case returns 500 (current code proceeds to Supabase) or 200, not 400. FAIL expected.

- [ ] **Step 3: Implement** in `api/applications.js`:
  - Add `const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;` (same pattern as `api/_lib/staff.js` line 1).
  - Keep the existing missing-fields 400; add: if `email` is provided but fails `EMAIL_PATTERN` → 400 `'A valid email address is required.'`; then **400 when `!email`** with message `'Email address is required.'` (email is now mandatory).
  - Replace the `applications` insert loop: keep the 3-attempt `23505` retry, but insert into `pending_applications` (`reference_number, email, payload: { applicant_name, contact_info, application_type, fee_amount, fee_category, details }, otp_hash, otp_expires_at`), selecting `reference_number` back. Before the loop, delete expired staging rows: `sb.from('pending_applications').delete().lt('otp_expires_at', new Date().toISOString())`.
  - Delete the `application_details` insert block (details ride in `payload` now).
  - Keep the best-effort OTP send + demo `console.log` fallback as-is.
  - Respond `{ data: { reference_number, requires_email_verification: true, otp_sent } }`.

- [ ] **Step 4: Run tests** — `node --test tests/applications-submit.test.mjs` → PASS.

- [ ] **Step 5: Commit**

```bash
git add api/applications.js tests/applications-submit.test.mjs
git commit -m "applications: stage submission pending OTP instead of inserting"
```

### Task 3: `verify-email` creates the application from the pending row

**Files:**
- Modify: `api/applications/verify-email.js`
- Test: `tests/verify-email.test.mjs` (new)

**Interfaces:**
- Consumes: pending row shape from Task 2.
- Produces: `expandPendingApplication(pendingRow)` → `{ applicationInsert, detailRows }` (exported via `module.exports.expandPendingApplication`); response shape `{ data: { verified: true, message: string, application: { id, reference_number, applicant_name, application_type, fee_amount, fee_category, status, email, created_at } } }` consumed by Task 5 for uploads.

- [ ] **Step 1: Write the failing test** for the pure helper:

```js
const { expandPendingApplication } = require('../api/applications/verify-email.js');
const row = { id: 'p1', email: 'A@Example.com', payload: {
  applicant_name: 'A', contact_info: '0917', application_type: 'sanitary_permit_new_renewal',
  fee_amount: 130, fee_category: 'Amusement', details: { home_address: 'X', business_name: 'Y' } } };
const { applicationInsert, detailRows } = expandPendingApplication(row);
// Then
assert.equal(applicationInsert.email, 'A@Example.com');
assert.equal(applicationInsert.email_verified, true);
assert.equal(applicationInsert.status, 'pending');
assert.equal(applicationInsert.fee_amount, 130);
assert.equal(detailRows.length, 2);
assert.deepEqual(detailRows[0], { application_id: 'p1', field_name: 'home_address', field_value: 'X' });
```

- [ ] **Step 2: Run to verify failure** — `node --test tests/verify-email.test.mjs` → `expandPendingApplication` is not a function. FAIL expected.

- [ ] **Step 3: Implement** in `api/applications/verify-email.js`:
  - `function expandPendingApplication(pendingRow)`: build `applicationInsert` `{ reference_number, applicant_name, contact_info, application_type, fee_amount, fee_category, status: 'pending', email, email_verified: true }` from `payload`; build `detailRows` from `payload.details` entries with the same slicing as the old handler (`field_name` slice 120, `field_value` slice 2000, `application_id: pendingRow.id`). Export it on `module.exports`.
  - Rewrite the handler: select from `pending_applications` by `reference_number` (`id, email, otp_hash, otp_expires_at, payload`); 404 `'Application not found or already verified.'` when missing; keep the existing email-match (403), expiry (400), OTP (401) checks; insert into `applications` with `.select('id, reference_number, applicant_name, application_type, fee_amount, fee_category, status, email, created_at').single()`; insert `detailRows` into `application_details` (500 `'Failed to save application details.'` on error); delete the pending row by `id`; respond 200 `{ data: { verified: true, message: 'Email verified successfully.', application: createdRow } }`.

- [ ] **Step 4: Run tests** — `node --test tests/verify-email.test.mjs` → PASS.

- [ ] **Step 5: Commit**

```bash
git add api/applications/verify-email.js tests/verify-email.test.mjs
git commit -m "verify-email: create application from pending row after OTP"
```

### Task 4: `resend-otp` targets pending rows

**Files:**
- Modify: `api/applications/resend-otp.js`

**Interfaces:**
- Consumes: pending row shape from Task 2.
- Produces: unchanged response `{ data: { sent, message } }`.

- [ ] **Step 1: Rewrite the query** — select from `pending_applications` by `reference_number` (`id, email, otp_expires_at`); 404 `'No pending verification found for this reference number.'` when missing; keep email-match 403 (compare against pending row's `email`); keep regen (`generateOtp`/`hashOtp`/`getOtpExpiryTimestamp`) but `update` the pending row; keep the send + demo console fallback and response as-is. Drop the `email_verified` branch (pending rows are by definition unverified).

- [ ] **Step 2: Sanity check** — `node --test tests/` → whole suite still passes (no test targets this handler; suite guards regressions elsewhere).

- [ ] **Step 3: Commit**

```bash
git add api/applications/resend-otp.js
git commit -m "resend-otp: operate on pending_applications staging rows"
```

### Task 5: Client — email required, uploads after verification

**Files:**
- Modify: `application.html`, `js/db.js`, `AGENTS.md`

**Interfaces:**
- Consumes: Task 2 response (no `id`), Task 3 `result.application` (`{ id, reference_number, ... }`), existing `uploadFile(applicationId, file, undefined, { fieldName, referenceNumber })`.

- [ ] **Step 1: `js/db.js` — `verifyApplicantEmail` returns the application.** API path (line ~1903): success returns `{ success: true, message, application: apiResult.data.application || null }`; error paths unchanged. Demo path (line ~1926): after `row.email_verified = true`, return `{ success: true, message: 'Email verified successfully.', application: normalizeApplicationRecord(row) }`.

- [ ] **Step 2: `application.html` — email required.** Input `#email_address` (line 96): drop `placeholder="optional"`, add `required aria-required="true"`, add `<div class="form-error" id="err-email_address" role="alert">Please enter your email address.</div>` (copy the `err-home_address` pattern, line 103). Add `'email_address'` to the required-id list in `validateApplicantForm()` (line 406).

- [ ] **Step 3: `application.html` — move uploads into the verify handler.** In the `btn-verify-email` success branch (line 788): stash `const app = result.application;` and run the upload loop there (copy the loop from the submit handler, lines 895-910, substituting `app.id` / `app.reference_number`); then show the success panel as it does today. Delete the now-dead upload branch from the submit handler (the `if (!appRecord.requires_email_verification || !appRecord.email_provided)` block, lines 893-911) — email is always required, so uploads can never run pre-verify again.

- [ ] **Step 4: `AGENTS.md`** — update the `POST /api/applications` bullet: it stages a pending application and issues an OTP (email required); the application row is created by `POST /api/applications/verify-email` after OTP verification.

- [ ] **Step 5: Manual verification (demo mode)** — run `npx serve .`, open the application form: empty email must block step 1 with the inline error; valid submission shows the OTP panel with the code in the browser console (F12); wrong code shows an error; correct code shows success **and** selected files upload (Network tab shows upload calls); staff admin list (`admin/`) does not show the application before verification and does after.

- [ ] **Step 6: Full suite + commit**

```bash
node --test tests/
git add application.html js/db.js AGENTS.md
git commit -m "client: require email, upload files after OTP verification"
```
