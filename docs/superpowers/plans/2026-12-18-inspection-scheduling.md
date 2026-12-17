# Inspection Scheduling + Offline Inspector App — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Admin schedules inspections against applications; the assigned inspector runs them from an Android phone — fully offline-capable (photos + findings saved locally, uploads and completion sync when internet returns); admin makes the final approve/reject call.

**Architecture:** Clone the existing `seminars` pattern end-to-end: an `inspections` table + admin page; a mobile-first `inspector.html` in the same repo whose app shell is served by a service worker and whose working state lives in IndexedDB, with a sync queue that pushes files + completion through the existing upload API when online. No build step, no new dependencies.

**Tech Stack:** Static HTML/ES modules, Supabase (Postgres + Auth + Storage, RLS), Vercel serverless functions (`api/`), Service Worker + IndexedDB, `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-18-inspection-scheduling-design.md` (read both; the spec is authoritative on intent and non-goals).

## Global Constraints

- No build/lint tooling exists — pure static files; ES modules need an HTTP server: `npx serve .` (`serve.json` defaults stay untouched).
- No new npm dependencies (IndexedDB wrapper is hand-rolled; no `idb` package).
- Supabase SDK stays loaded via `<script src="https://cdn.jsdelivr.net/npm/@supabase/supab-js@2"></script>` CDN tag; when absent, `js/db.js` falls back to the localStorage demo store — every new db function gets a demo path (`INSPECTIONS_KEY = 'rhu_inspections'`, `STAFF_KEY = 'rhu_staff_members'`).
- Follow the file's existing migration style in `supabase_schema.sql`: `create table if not exists`, `alter table ... add column if not exists`, and the `do $$ ... $$` loop that drops and recreates the `applications_status_check` constraint (keep the previous status list plus the new values — the loop drops whatever CHECK exists, so the add must list ALL current values: pending, for_payment, seminar_scheduled, approved, rejected, needs_revision, inspection_scheduled, inspection_completed).
- Authorization boundary stays server-side RLS (`is_staff()`); pages are UX gates only (js/auth.js header comment).
- Badge classes available in `css/styles.css` (469–475): `badge-pending`, `badge-payment`, `badge-approved`, `badge-rejected`, `badge-revision`, `badge-warning` — use only these.
- Applicant-facing copy uses `toLocaleString('en-PH', { dateStyle: 'medium', timeStyle: 'short' })` (see js/seminars.js:64).
- Tests run with `node --test tests/` (no test script in package.json). Only pure modules are unit-testable (`js/*.js` imports of browser globals break under Node — db.js is NOT imported by tests).

## Review Focus

Failure modes the spec implies but unit tests can't fully exercise — each is pinned by the test or manual step named here:

1. **Offline capture survives app kill** — a photo taken with no signal must be in IndexedDB at capture time, never held only in memory. Pinned: Task 2 `planSyncActions` test (files present ⇒ upload action queued) + Task 7 manual step (capture offline, kill tab, reopen — photo still listed).
2. **Admin cancels while inspector is offline** — completion must not silently overwrite a cancelled inspection. Pinned: Task 2 `planSyncActions('conflict') → []` test + Task 3 `completeInspection` conditional-update branch + Task 7 conflict badge.
3. **Service worker must not break other pages** — `sw.js` never intercepts `/api/*` or `*.supabase.co`; non-inspector pages keep working online. Pinned: Task 6 manual step.
4. **Long-offline token expiry** — sync must stop on auth failure and keep the queue intact (no drops, no partial states). Pinned: Task 7 manual step (expire/clear session → Sync now → items stay `pending_sync`).
5. **Duplicate sync** — double-tap of Sync / repeated `online` events must not duplicate files or complete twice. Pinned: Task 2 test (`synced` ⇒ no actions) + per-file `uploaded` flag + Task 3 conditional update.

---

### Task 1: Schema — inspections, new statuses, staff roles, inspection file links

**Files:**
- Modify: `supabase_schema.sql`

**Interfaces:**
- Consumes: existing `seminars` table block as the structural template (lines 132–165); existing `do $$` constraint-recreation block (lines 36–53); existing staff RLS policy pattern (lines 297–349).
- Produces: `public.inspections` table; `applications.status` values `inspection_scheduled`, `inspection_completed`; `staff_members.role`; `uploaded_files.inspection_id`; `upload_sessions.inspection_id`; `logs.actor_type` value `inspector` — consumed by Tasks 3, 4, 5, 7.

- [ ] **Step 1: Add the schema block**

Add after the `seminar_attendees` block, and extend the existing blocks in place (same idempotent style):

```sql
create table if not exists public.inspections (
  id             uuid        primary key default gen_random_uuid(),
  application_id uuid        not null references public.applications(id) on delete cascade,
  inspector_id   uuid        not null references auth.users(id) on delete cascade,
  scheduled_at   timestamptz not null,
  location       text        default '',
  notes          text        default '',
  status         text        not null default 'scheduled'
                               check (status in ('scheduled','in_progress','completed','cancelled')),
  result         text        check (result is null or result in ('pass','fail')),
  findings       text        default '',
  created_at     timestamptz not null default now(),
  completed_at   timestamptz
);
create index if not exists idx_inspections_application_id on public.inspections (application_id);
create index if not exists idx_inspections_inspector_id   on public.inspections (inspector_id, scheduled_at);
```

Also, in place:
- Extend the `do $$` block's final `applications_status_check` to the 8 values listed in Global Constraints.
- `alter table public.staff_members add column if not exists role text not null default 'admin' check (role in ('admin','inspector'));`
- `alter table public.uploaded_files add column if not exists inspection_id uuid references public.inspections(id) on delete set null;`
- `alter table public.upload_sessions add column if not exists inspection_id uuid;` (no FK — sessions are service-role-only, keep them policy-free)
- Extend the `logs.actor_type` CHECK to `('admin','applicant','inspector')` (recreate the constraint the same way as the status CHECK if it exists as a named constraint; otherwise leave the inline check on the create and add the do-$$ drop/recreate for existing DBs).
- RLS: `alter table public.inspections enable row level security;` add `public.inspections` to the revoke list and to the authenticated grant list; add policy `staff_all_inspections ... for all to authenticated using (public.is_staff()) with check (public.is_staff());` — exact pattern of `staff_all_seminars` (line 327).

- [ ] **Step 2: Verify the SQL file parses cleanly and tests still pass**

Run: `node --test tests/`
Expected: all pass (schema file is not executed by tests; this catches nothing breaking).

Run: `node --check supabase_schema.sql` is not applicable (SQL) — instead re-read the edited do-$$ block and confirm all 8 status values appear exactly once in the final `add constraint`.

- [ ] **Step 3: Commit**

```bash
git add supabase_schema.sql
git commit -m "schema: inspections table, inspection statuses, staff roles"
```

---

### Task 2: `js/inspections.js` — pure helpers (normalize, badges, sync planning)

**Files:**
- Create: `js/inspections.js`
- Test: `tests/inspections.test.mjs`

**Interfaces:**
- Consumes: nothing (pure module, mirrors `js/seminars.js` style).
- Produces (consumed by Tasks 3, 5, 6, 7):
  - `INSPECTION_SCHEDULED_STATUS = 'inspection_scheduled'` (application status set when scheduled)
  - `INSPECTION_COMPLETED_STATUS = 'inspection_completed'` (application status set when completed)
  - `INSPECTION_STATUSES = ['scheduled','in_progress','completed','cancelled']`
  - `INSPECTION_RESULTS = ['pass','fail']`
  - `normalizeInspectionStatus(value) -> string` (invalid ⇒ `'scheduled'`)
  - `normalizeInspectionResult(value) -> 'pass'|'fail'|null`
  - `normalizeInspectionRecord(record) -> object|null` — keys: `id, application_id, inspector_id, scheduled_at, location, notes, status, result, findings, completed_at, created_at` (accept snake_case only, like `normalizeSeminarRecord`; `location/notes/findings` default `''`, `completed_at/created_at` default `null`)
  - `getInspectionStatusBadgeClass(status) -> string` — `'badge-warning'` (scheduled), `'badge-revision'` (in_progress), `'badge-approved'` (completed), `'badge-rejected'` (cancelled)
  - `getResultBadgeClass(result) -> string` — pass ⇒ `'badge-approved'`, fail ⇒ `'badge-rejected'`, null ⇒ `'badge-pending'`
  - `buildInspectionNotice({ scheduledAt, location, notes }) -> string` — "Your sanitary inspection is scheduled for {formattedDate}{ at location}.{ Notes: notes}" using the en-PH format
  - `planSyncActions(localRecord) -> string[]` — pure sync decision for the offline queue:
    - `local_status` is `'pending_sync'` ⇒ `['upload-files', 'complete-inspection']`, minus `'upload-files'` when every entry in `localRecord.files` has `uploaded === true` (missing/empty `files` ⇒ no upload action)
    - `'conflict'` or `'synced'` ⇒ `[]`
    - anything else (e.g. `'draft'`, missing record) ⇒ `[]`

- [ ] **Step 1: Write the failing test** — `tests/inspections.test.mjs`, `import test from 'node:test'; import assert from 'node:assert/strict';` mirroring `tests/seminars.test.mjs`:

```js
test('normalizeInspectionRecord keeps the relevant fields and coerces invalid values', () => {
  const record = normalizeInspectionRecord({
    id: 'ins-1', application_id: 'app-1', inspector_id: 'u-1',
    scheduled_at: '2026-12-20T09:00:00+08:00',
    location: 'Purok 2, Narra', notes: 'Bring permit copy.',
    status: 'bogus', result: 'maybe', findings: 'OK',
  });
  assert.equal(record.status, 'scheduled');
  assert.equal(record.result, null);
  assert.equal(record.completed_at, null);
});

test('status and result badge classes use existing css classes', () => {
  assert.equal(getInspectionStatusBadgeClass('scheduled'), 'badge-warning');
  assert.equal(getInspectionStatusBadgeClass('in_progress'), 'badge-revision');
  assert.equal(getInspectionStatusBadgeClass('completed'), 'badge-approved');
  assert.equal(getInspectionStatusBadgeClass('cancelled'), 'badge-rejected');
  assert.equal(getResultBadgeClass('pass'), 'badge-approved');
  assert.equal(getResultBadgeClass('fail'), 'badge-rejected');
  assert.equal(getResultBadgeClass(null), 'badge-pending');
});

test('buildInspectionNotice includes date, location and notes', () => {
  const notice = buildInspectionNotice({ scheduledAt: '2026-12-20T09:00:00+08:00', location: 'Purok 2', notes: 'Bring permit copy.' });
  assert.match(notice, /Purok 2/);
  assert.match(notice, /Bring permit copy\./);
});

test('planSyncActions queues upload and completion only for pending records', () => {
  const base = { local_status: 'pending_sync' };
  assert.deepEqual(planSyncActions({ ...base, files: [{ uploaded: false }] }), ['upload-files', 'complete-inspection']);
  assert.deepEqual(planSyncActions({ ...base, files: [{ uploaded: true }] }), ['complete-inspection']);
  assert.deepEqual(planSyncActions({ ...base, files: [] }), ['complete-inspection']);
  assert.deepEqual(planSyncActions({ local_status: 'synced' }), []);
  assert.deepEqual(planSyncActions({ local_status: 'conflict', files: [{ uploaded: false }] }), []);
  assert.deepEqual(planSyncActions({ local_status: 'draft' }), []);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/inspections.test.mjs`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `js/inspections.js`** — every export from the Interfaces block; no more (this module has no DOM, no storage, no imports).

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/`
Expected: PASS (new file + all existing).

- [ ] **Step 5: Commit**

```bash
git add js/inspections.js tests/inspections.test.mjs
git commit -m "inspections: pure helpers for status, badges, notices, sync planning"
```

---

### Task 3: `js/db.js` — inspections CRUD, staff list, demo stores, `uploadFile` inspection link

**Files:**
- Modify: `js/db.js`

**Interfaces:**
- Consumes: Task 1 schema columns; Task 2 `normalizeInspectionRecord`, `INSPECTION_SCHEDULED_STATUS`, `INSPECTION_COMPLETED_STATUS` (add `import { ... } from './inspections.js'` at the top of db.js).
- Produces (consumed by Tasks 5, 7, 8):
  - `scheduleInspection(applicationId, payload) -> {data, error}` — payload `{ inspector_id, scheduled_at, location = '', notes = '' }`; validates `inspector_id` + `scheduled_at` present (error message `'Inspector and date are required.'`); inserts into `inspections`; sets application status `inspection_scheduled`; `logAdminAction('Scheduled inspection', {...})`. Demo path mirrors `scheduleSeminar`'s demo path (local record + `appRow.inspection_details`).
  - `fetchInspections({ search = '', status = '', page = 1, perPage = 15 } = {}) -> {data, error}` — select `'*, applications(reference_number, applicant_name, application_type)'`, order `scheduled_at` desc, paginated like `fetchSeminars` (line 866); `status` filters `.eq('status', status)` when non-empty; `search` filters on `applications.reference_number.ilike` + `location.ilike` (`.or(...)`). Demo path joins `_loadStore()` for the application fields.
  - `fetchInspectionById(id) -> {data, error}` — same select as `fetchInspections`, `.eq('id', id).single()`.
  - `fetchMyInspections(inspectorId) -> {data, error}` — same select, `.eq('inspector_id', inspectorId)`, order `scheduled_at` ascending (upcoming first).
  - `updateInspection(id, updates) -> {data, error}` — `updates` may contain `inspector_id, scheduled_at, location, notes, status`; builds an insert-object from only those keys (reject empty with `'Nothing to update.'`); when `status` present, `logAdminAction('Updated inspection', {...})`. Demo path mutates the local row.
  - `completeInspection(inspection, { result, findings = '' }) -> { data, error, conflict }` — `inspection` is a record with `id` + `application_id` (this is the offline-queue entry point, so it takes the object, not just an id). Supabase path: `update({ status:'completed', result, findings, completed_at: new Date().toISOString() }).eq('id', inspection.id).in('status', ['scheduled','in_progress']).select('id')` — if zero rows returned ⇒ return `{ data: null, conflict: true, error: null }` (Review Focus #2/#5). On success: set application status `INSPECTION_COMPLETED_STATUS`, `logAdminAction('Completed inspection', {...})`, return `{ data, conflict: false, error: null }`. Demo path: same conditional against the local store.
  - `fetchStaffMembers({ role = '' } = {}) -> {data, error}` — `select('user_id, email, role, active')`, `.eq('active', true)`, `.eq('role', role)` when non-empty, order `email`. Demo path: `STAFF_KEY` store; on first read, if empty, seed one admin (`{ user_id: 'demo-admin', email: 'admin@demo.local', role: 'admin', active: true }`) and one inspector (`{ user_id: 'demo-inspector', email: 'inspector@demo.local', role: 'inspector', active: true }`).
  - `uploadFile(applicationId, file, options = {})` — extended: when `options.inspectionId` is set, include `inspectionId` in the `/uploads/sign` and `/uploads/complete` JSON bodies (line ~1230 area). Demo path unchanged.
  - `normalizeApplicationRecord` (line 302): also maps `inspections` rows → `inspections: rows, inspection_details: rows[0] || null, inspection: rows[0] || null` (exact shape of the seminar mapping).
  - `fetchByReferenceNumber` select (line 653): append `, inspections(*)`.
  - Export all new functions in the export list at line 1402.

- [ ] **Step 1: Implement** following the named seminar twins line-by-line (insert/update shapes, demo stores, log calls, error returns). No new helpers beyond what's listed.

- [ ] **Step 2: Run the suite to confirm nothing broke**

Run: `node --test tests/`
Expected: PASS (db.js is not under test; this catches syntax errors only).

- [ ] **Step 3: Demo-mode smoke check**

Run: `npx serve .` → open `admin/applications.html` (demo mode), in the browser console run the module imports and call `scheduleInspection` on a demo application, then `fetchInspections()` — expect the record with application fields joined, application status `inspection_scheduled`.

- [ ] **Step 4: Commit**

```bash
git add js/db.js
git commit -m "db: inspections CRUD, staff list, inspection-linked uploads, demo store"
```

---

### Task 4: API — inspection-aware uploads + status projection

**Files:**
- Modify: `api/uploads/sign.js`, `api/uploads/complete.js`, `api/_lib/status.js`, `api/status.js`
- Test: `tests/inspection-status-projection.test.mjs`

**Interfaces:**
- Consumes: Task 1 columns `upload_sessions.inspection_id`, `uploaded_files.inspection_id`.
- Produces: `/api/uploads/sign` + `/api/uploads/complete` accept optional `inspectionId` (uuid) in the JSON body and persist it; `GET /api/status` response gains `inspections[]` (`{id, scheduled_at, location, notes, status, result, findings}`), `inspection_details`, `inspection` aliases — consumed by Task 8's status page and Task 7's online sync.
- Note: `uploaded_files.inspection_id` is set ONLY via the upload-session copy (server-side); there is no client-direct write.

- [ ] **Step 1: Write the failing test** — `tests/inspection-status-projection.test.mjs` (CommonJS, mirroring `tests/security-contracts.test.mjs` line 13):

```js
const { projectApplicationStatus } = require('../api/_lib/status.js');

const application = { id: 'a-1', reference_number: 'RHU-1', applicant_name: 'A', application_type: 't', status: 'inspection_scheduled', created_at: 'd', updated_at: 'd' };

test('status projection includes inspections and inspection_details', () => {
  const out = projectApplicationStatus({
    application,
    inspections: [{ id: 'i-1', application_id: 'a-1', scheduled_at: '2026-12-20T09:00:00Z', location: 'Purok 2', notes: '', status: 'scheduled', result: null, findings: '' }],
  });
  assert.equal(out.inspections.length, 1);
  assert.equal(out.inspection_details.scheduled_at, '2026-12-20T09:00:00Z');
  assert.equal(out.inspection, out.inspection_details);
  assert.deepEqual(Object.keys(out.inspections[0]).sort(), ['findings', 'id', 'location', 'notes', 'result', 'scheduled_at', 'status']);
});

test('status projection without inspections yields empty list and null details', () => {
  const out = projectApplicationStatus({ application });
  assert.deepEqual(out.inspections, []);
  assert.equal(out.inspection_details, null);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/inspection-status-projection.test.mjs`
Expected: FAIL (`inspections` key missing).

- [ ] **Step 3: Implement**
  - `_lib/status.js`: in `projectApplicationStatus`, mirror the seminars block (lines 30–37) for `input.inspections` → `inspections`, `inspection_details = inspections[0] || null`, `inspection` alias; add the three keys to the returned object.
  - `api/status.js`: append `, inspections(id, application_id, scheduled_at, location, notes, status, result, findings)` to the select (line 22) and pass `inspections: data.inspections` into the projection call (line 43).
  - `api/uploads/sign.js`: read `const inspectionId = readString(req.body?.inspectionId);` — if non-empty and not matching the file's `UUID_PATTERN` (line 6) ⇒ 400 `'Invalid upload metadata.'`; if non-empty, add `inspection_id: inspectionId` to the `upload_sessions` insert (line 60).
  - `api/uploads/complete.js`: add `inspection_id: session.inspection_id || null` to the `uploaded_files` insert (line 121).

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/`
Expected: PASS (new + `security-contracts` still green).

- [ ] **Step 5: Commit**

```bash
git add api/uploads/sign.js api/uploads/complete.js api/_lib/status.js api/status.js tests/inspection-status-projection.test.mjs
git commit -m "api: inspection-aware uploads and status projection"
```

---

### Task 5: Admin page `admin/inspections.html` + console-wide status wiring

**Files:**
- Create: `admin/inspections.html`
- Modify: `admin/dashboard.html`, `admin/applications.html`, `admin/review.html`, `admin/reports.html`, `admin/logs.html`, `admin/services.html`, `admin/seminars.html` (sidebar nav only), `admin/applications.html` (badge map line 218 + filter option line 78), `admin/dashboard.html` (badge map line 220), `admin/review.html` (badge map line 376 + status dropdown line 128)

**Interfaces:**
- Consumes: `requireStaffSession`, `showStaffEmail` (js/auth.js); Task 3 `scheduleInspection`, `fetchInspections`, `updateInspection`, `fetchStaffMembers`, `fetchByReferenceNumber`; Task 2 badge helpers.
- Produces: working admin console for the whole schedule→reassign→cancel→review-findings loop.

- [ ] **Step 1: Create `admin/inspections.html`** — clone `admin/seminars.html` structure exactly (same sidebar/topbar/scripts layout, title "Inspection Management"):
  - Create form card: application lookup — text input `#inspection-reference` + "Lookup" button; on lookup, `fetchByReferenceNumber(value.trim())` and show applicant name + type in `#lookup-result` (store `application_id` in a module variable; error toast on not found); inspector `<select id="inspector-select">` populated from `fetchStaffMembers({ role: 'inspector' })` (`option` value = `user_id`, label = `email`); `#inspection-date` datetime-local; `#inspection-location` text; `#inspection-notes` textarea; `#btn-create-inspection` calls `scheduleInspection(selectedApplicationId, {...})`, clears the form, reloads the table.
  - List card: status filter `<select id="status-filter">` (All + the four inspection statuses); table with columns Application (reference + applicant name from the embedded `applications`), Inspector email, Date, Location, Status badge (Task 2 helper), Result badge; row actions: **Reschedule** (inline datetime prompt → `updateInspection(id, { scheduled_at })`), **Reassign** (inline select of inspectors → `updateInspection(id, { inspector_id })`), **Cancel** (confirm() → `updateInspection(id, { status: 'cancelled' })`). Completed rows show `findings` in an expandable details row (`<details>` element per row).
  - Guard: `requireStaffSession()` + `showStaffEmail` like seminars.html does.
- [ ] **Step 2: Wire the console** — add `<a href="inspections.html">🔎 Inspections</a>` nav item after the Seminars link in all seven admin sidebars; add `inspection_scheduled: ['badge-warning', '🔎 Inspection Scheduled']` and `inspection_completed: ['badge-revision', '✅ Inspection Completed']` to the three badge maps; add the two `<option>`s to the applications.html filter (line 78) and review.html status dropdown (line 128) — labels identical to the badge copy.
- [ ] **Step 3: Manual check**

Run: `npx serve .` → `admin/inspections.html` (demo mode): schedule against a demo application reference, verify the application moves to `inspection_scheduled` in applications.html, reschedule, reassign, cancel, and that cancelled rows stop showing under the `scheduled` filter.

- [ ] **Step 4: Commit**

```bash
git add admin/
git commit -m "admin: inspection scheduling page, nav entries, new status badges"
```

---

### Task 6: Offline shell — `js/idb.js`, `sw.js`, `manifest.webmanifest`

**Files:**
- Create: `js/idb.js`, `sw.js` (repo root), `manifest.webmanifest` (repo root)

**Interfaces:**
- Produces (consumed by Task 7):
  - `openInspectorDb() -> Promise<IDBDatabase>` — version 1, one object store: `inspections` (keyPath `'id'`). Captured photos are stored directly on the inspection record (`record.files = [{ file: File, fileName, fileType, uploaded: false }]`) — `File` objects are structured-cloneable, so no second store and no joins.
  - `idbPut(storeName, value, key?)`, `idbGet(storeName, key)`, `idbGetAll(storeName)`, `idbDelete(storeName, key)` — promise wrappers that call `openInspectorDb()` per operation (no caching of connections; page-lifetime is short).
  - `sw.js` behavior (pinned — Review Focus #3):
    1. Requests to same-origin `/api/*` and any `*.supabase.co` URL: **never intercepted** (return early, default fetch).
    2. GET requests for same-origin `.html/.css/.js/.webmanifest/.png` and GETs to `https://cdn.jsdelivr.net/*` (the Supabase SDK): cache-first against cache `'inspector-static-v1'`, populate on miss, network fallback on cache miss + failure passthrough.
    3. Everything else: default.
    - `install`: `cache.addAll(['./inspector.html', './manifest.webmanifest'])`, `skipWaiting()`; `activate`: delete other caches, `clients.claim()`.
- `manifest.webmanifest`: `name 'NARRA MHO Inspector'`, `short_name 'Inspector'`, `start_url './inspector.html'`, `display 'standalone'`, `background_color`/`theme_color` copied from `css/styles.css` `:root` primary color, `icons` pointing at `assets/logo/Narra-Logo.png` (`512x512` entry).

- [ ] **Step 1: Implement all three files.** `js/idb.js` is ~50 lines of promise wrappers — no dependencies, no helpers beyond the five functions.

- [ ] **Step 2: Manual offline check**

Run: `npx serve .` → open `inspector.html` (page shell exists after Task 7; for this task verify with a placeholder body or check after Task 7). Register the SW via DevTools → Application, then DevTools → Network → Offline, reload `inspector.html`: shell still renders. Reload `index.html` and `admin/dashboard.html` **online**: unaffected (SW passthrough).

- [ ] **Step 3: Commit**

```bash
git add js/idb.js sw.js manifest.webmanifest
git commit -m "inspector: offline app shell (service worker, idb wrapper, manifest)"
```

---

### Task 7: `inspector.html` — mobile page with offline queue + sync

**Files:**
- Create: `inspector.html` (repo root)
- Modify: none (all helpers exist)

**Interfaces:**
- Consumes: Task 3 (`fetchMyInspections`, `completeInspection`, `uploadFile` w/ `inspectionId`, demo paths), Task 2 (all helpers), Task 6 (`openInspectorDb`, `idbPut/Get/GetAll/Delete`, SW registration), `requireStaffSession` (js/auth.js), `getSupabaseClient` (js/supabase.js).
- Produces: the complete inspector workflow; nothing downstream consumes it.

- [ ] **Step 1: Build the page** — mobile-first (viewport meta, single column, `css/styles.css`), `<link rel="manifest" href="./manifest.webmanifest">`, SW registration guarded by `'serviceWorker' in navigator`. Sections:
  - **Connection bar**: online/offline pill (`navigator.onLine` + `online`/`offline` events), pending-sync count, "Sync now" button.
  - **List view**: "My Inspections" — render from IndexedDB, never directly from network (network only refreshes the cache). Cards show applicant name, reference, type, scheduled date, location, server-status badge, plus local-state badge (`pending sync` ⇒ `badge-payment`, `conflict` ⇒ `badge-rejected`). Empty state explains new assignments arrive when online.
  - **Detail view** (per inspection, back button to list): applicant/reference/type block; requirements note "Document viewing needs internet" with file names + signed links (online only — build links the same way `admin/review.html` displays uploaded files); findings `<textarea>`; result `<select>` (blank/pass/fail); photo capture `<input type="file" accept="image/*" multiple capture="environment">`; photo grid where every captured file is pushed onto `record.files` (`{ file: File, fileName: file.name, fileType: file.type, uploaded: false }`) and the record is written to IndexedDB **immediately on change** (Review Focus #1), thumbnails via `URL.createObjectURL`; "Save Draft" (findings/result to the local record, `local_status` unchanged unless it was `'synced'`, in which case ⇒ `'draft'`); "Mark as Done" (requires a chosen result — error toast otherwise; sets `result`, `findings`, `completed_at = now`, `local_status = 'pending_sync'`, then calls `syncAll()`).
  - **Sync engine** `syncAll()`: if `!navigator.onLine` return; for each IndexedDB record with `local_status === 'pending_sync'`: `planSyncActions(record)`; for `'upload-files'`: loop `record.files` entries with `uploaded !== true` → `uploadFile(record.application_id, entry.file, { inspectionId: record.id })` (db.js compresses images internally) → set `uploaded = true` and persist the record; any thrown error ⇒ **stop syncing this record, keep it `pending_sync`** (Review Focus #4) but continue with other records; for `'complete-inspection'`: `completeInspection(record, { result, findings })` ⇒ `conflict` ⇒ `local_status = 'conflict'` (Review Focus #2), success ⇒ `local_status = 'synced'`, `status = 'completed'`. Refresh badges/counts after. Also run on `online` event and page load. Guard against concurrent runs with a module-level `syncing` flag (Review Focus #5).
  - **Pull** `refreshFromServer()`: online-only; `const { data } = await fetchMyInspections(user.id)`; for each server row, overwrite server-managed fields in the IndexedDB record but preserve `findings`, `result`, `local_status`, and the `files` entries when `local_status !== 'synced'`; rows absent server-side (cancelled/reassigned away) keep their local record (conflict logic handles completion). Then render.
  - Auth: `requireStaffSession()`; if the returned staff row is an admin (role available from Task 8's auth change — until then, demo user), still works; show a small link to the admin console. Demo mode (`staff.demo`) uses the db.js demo stores — same code path, `fetchMyInspections('demo-inspector')`.
- [ ] **Step 2: Manual offline loop check**

Run: `npx serve .` on desktop with DevTools mobile emulation → login → open inspector page → DevTools Network Offline → capture 2 photos, type findings, pick result, Mark as Done → badge `pending sync` → kill the tab, reopen offline: photos + draft intact (Review Focus #1) → back Online: sync runs, badge clears. Then as admin: cancel a scheduled inspection, have the "inspector" complete it offline, come online → record shows `conflict`, no server overwrite (Review Focus #2/#4/#5 same loop).

- [ ] **Step 3: Commit**

```bash
git add inspector.html
git commit -m "inspector: offline-first mobile inspection page with sync queue"
```

---

### Task 8: Role routing + applicant status page

**Files:**
- Modify: `js/auth.js`, `admin/login.html`, `status.html`

**Interfaces:**
- Consumes: Task 1 `staff_members.role`; Task 4 `inspection_details` in `/api/status` + Task 3 `inspections(*)` in `fetchByReferenceNumber`; Task 2 `buildInspectionNotice`.
- Produces: inspectors land on `inspector.html` after login; applicants see inspection schedule/result.

- [ ] **Step 1: `js/auth.js`** — `fetchActiveStaffRow` select becomes `'user_id, email, role, active'` (returns the role; no other change).
- [ ] **Step 2: `admin/login.html`** — after the staff check (line 117), replace the unconditional `window.location.href = 'dashboard.html'` (line 124) with `staff.role === 'inspector' ? '../inspector.html' : 'dashboard.html'`.
- [ ] **Step 3: `status.html`** —
  - `STATUS_CONFIG` (line 143): add `inspection_scheduled: { label: 'Inspection Scheduled', class: 'badge-warning', icon: '🔎', timelineClass: 'active' }` and `inspection_completed: { label: 'Inspection Completed', class: 'badge-revision', icon: '✅', timelineClass: 'active' }`.
  - Add both statuses to the `done:` arrays in the timeline steps (lines 244, 252) and to the step-2 label ternary.
  - Add an inspection notice box mirroring the seminar box (lines 266–292), driven by `app.inspection_details`: while `inspection_scheduled` show `buildInspectionNotice(...)`; when `inspection_completed` show result (`Passed`/`Failed`) + findings text.
- [ ] **Step 4: Verify**

Run: `node --test tests/` — PASS. Run: `npx serve .` → demo application with an inspection shows the notice on `status.html`; login as the demo inspector routes to `inspector.html`.

- [ ] **Step 5: Commit**

```bash
git add js/auth.js admin/login.html status.html
git commit -m "auth: role routing for inspectors; status page shows inspection schedule/result"
```
