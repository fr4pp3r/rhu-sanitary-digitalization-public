# Email required + OTP-gated application insert — design

Date: 2026-12-18
Status: approved (approach chosen by user: staging table)

## Intent and why

Today `POST /api/applications` inserts a live `applications` row before the OTP
email is confirmed, and email is optional. Consequences: unverified (and
bogus-email) rows sit in the staff queue and stats, and — an existing bug —
applicants who provide an email never get their files uploaded
(`application.html` only runs the upload loop when verification is *not*
required, line 894).

Goal: email is mandatory; the `applications` row is created only after the OTP
is verified. This also fixes the upload bug, since uploads move to after
verification.

## Goals

- Email required at the API (400 without it) and in the application form.
- No row in `applications` until OTP verification succeeds.
- Reference number issued at submission (client contract unchanged: same
  reference used for verify/resend/status).
- File uploads happen after verification, once the application row exists.
- Demo/offline mode keeps its single-phase localStorage flow (email now always
  required client-side).

## Non-goals

- No rate limiting beyond the existing OTP expiry + resend cooldown.
- No DB `NOT NULL` on `applications.email` (legacy rows may be null; the API
  enforces the rule).
- No destructive migration: `applications.otp_hash` / `otp_expires_at` /
  `email_verified` columns stay (new flow just stops using them for staging;
  rows are inserted with `email_verified: true`).

## Approaches

- **A. Staging table (chosen).** New `pending_applications` table holds the
  payload + OTP until verified. Nothing enters `applications` pre-verification;
  staff views/stats need no filters. RLS enabled, no policies — only the
  service-role server client can touch it.
- **B. Draft status flag (rejected).** Insert with an `email_unverified`
  status and filter everywhere. Smaller diff, but unverified rows still live in
  the table and every reader (staff list, stats, status API) must remember the
  filter; not a real gate.

## Design

**Schema** (`supabase_schema.sql`): `public.pending_applications` —
`id uuid default gen_random_uuid()`, `reference_number text unique not null`,
`payload jsonb not null` (applicant_name, contact_info, application_type,
fee_amount, fee_category, details), `email text not null`, `otp_hash text`
(same hex check as `applications`), `otp_expires_at timestamptz not null`,
`created_at timestamptz not null default now()`. RLS enabled, no policies.

**`POST /api/applications`**: require `email_address` (400 if missing); compute
fee snapshot as today; generate OTP; insert pending row; best-effort OTP email
(failure = `otp_sent: false`, client shows Resend); before insert, delete
expired pending rows (`otp_expires_at < now()`) to keep the table clean.
Response: application-shaped stub with `reference_number`,
`requires_email_verification: true`, `otp_sent`. No `applications` row.

**`POST /api/applications/verify-email`**: find pending row by
`reference_number` (404 if none); check email match, expiry, OTP as today;
insert into `applications` (status `pending`, `email_verified: true`) +
`application_details` from `payload`; delete pending row; return the created
application (incl. `id`) so the client can upload files.

**`POST /api/applications/resend-otp`**: find pending row by
`reference_number` + `email` (404 if gone/expired); regenerate hash + expiry;
resend; return `otp_sent`.

**Client** (`application.html`, `js/db.js`): form requires email; after submit
always show the verify step; on verify success, run the existing upload loop
(moved into the verify handler) with the returned application, then show the
success panel. Demo path in `js/db.js`: unchanged behavior, email now always
present.

**Known trade-off** (accepted by user): if the OTP email fails to send, the
applicant cannot complete submission until resend works.
