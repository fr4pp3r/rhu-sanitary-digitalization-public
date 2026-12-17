# Inspection Scheduling + Inspector App — Design

Date: 2026-12-18 · Status: approved (approach + both open decisions confirmed by partner)

## Intent and why

The sanitary permit flow already lists "Conduct Sanitary Inspection" as a manual step
(js/data.js:461–578). This feature digitizes it: an admin schedules an inspection against an
application, the assigned inspector executes it in the field from an Android phone
(photos, docs, findings), marks it done, and the admin makes the final approve/reject decision.

## Goals

- Admin schedules an inspection from the existing admin console (application, inspector, date/time, location, notes).
- Inspector sees only their assigned inspections on a phone and can complete them on site.
- Inspection photos/docs are stored with the application via the existing upload pipeline.
- Applicant sees the inspection schedule and completion on the status page.
- Final application outcome stays an admin decision.

## Non-goals (v1)

- Push notifications.
- Per-service structured checklists (findings is a free-text textarea for now).
- App-store distribution.
- Viewing the application's submitted documents while offline (see Limits).

## Approaches considered

1. **Mobile web page in this repo (chosen)** — `inspector.html`, mobile-first, camera capture via
   `<input type="file" accept="image/*" capture="environment">`, installable via Add to Home Screen.
   Reuses staff auth, storage RLS, upload API, existing CSS. No new toolchain.
2. Capacitor wrapper — same page packaged as an APK. Rejected for v1: extra toolchain for no
   v1 requirement; remains the upgrade path if offline/push are needed later (no schema change).
3. Native Android app (Kotlin) — rejected: separate project, largest scope, nothing in v1 needs it.

## Decisions made (by partner)

- **Form factor:** mobile web page in this repo.
- **Completion flow:** inspector submits result (pass/fail) + findings; application moves to
  `inspection_completed`; admin sets approved / rejected / needs_revision as today.

## Design

### Flow

1. Admin (new `admin/inspections.html`, cloned from `admin/seminars.html`) picks an application
   (search by reference number), an inspector (`staff_members` where `role='inspector'`),
   date/time, location, notes. Saving sets application status → `inspection_scheduled`.
2. Inspector opens `inspector.html` on Android, logs in with their staff account
   (same `admin/login.html`); login routes by role (admin → dashboard, inspector → inspector.html).
   The list shows only inspections where `inspector_id = auth.uid()`.
3. Inspection detail: applicant name, application type, submitted requirements/files (readable via
   existing staff storage RLS — online only), findings textarea, camera capture (multi), optional
   docs, **Mark as Done** → choose result pass/fail, save findings.
4. Completion sets inspection `status='completed'`, `result`, `findings`, `completed_at`;
   application status → `inspection_completed`. Admin reviews findings in admin/inspections.html
   (and application review) and sets the final status with existing controls.
5. Applicant: `status.html` shows inspection date/location while `inspection_scheduled` and a
   completion notice after.

### Offline behavior (requirement)

The inspector area must work with no internet: perform the inspection, capture photos, write
findings, mark done. Uploads and server updates happen when internet returns.

- **App shell offline**: `sw.js` service worker (registered only from inspector.html) precaches
  the inspector app shell (inspector.html, css, js modules, manifest). Cache-first for same-origin
  assets; network passthrough for everything else so admin/applicant pages are unaffected.
- **Local store**: `js/idb.js` — small dependency-free IndexedDB promise wrapper (~50 lines). Two
  stores: `inspections` (cached assigned inspections + local draft state: findings, result, local
  status) and `queue` (photos/docs as Blobs + action records).
- **Pull (online)**: on load and on `online` event, fetch "my inspections" and replace the cached
  copies. New assignments appear only when online — that's fine by definition.
- **Push (sync queue)**: completing an inspection offline saves the draft + blobs to IndexedDB,
  marks it "pending sync" in the list. Sync runs on `online` event, on page load, and via a
  "Sync now" button: upload queued files through the existing `uploadFile()` flow, then
  `completeInspection`. Visible sync status (pending count / last sync time).
- **Auth offline**: Supabase session persists in localStorage; the cached session is used offline
  without network. First login and token refresh need connectivity — sync waits for a valid
  session (supabase-js refreshes on next online call); queued items retry.
- **Conflicts**: if admin cancelled/reassigned an inspection while the inspector was offline, the
  conditional completion update (`status in ('scheduled','in_progress')`) matches 0 rows → the
  item is flagged "sync conflict" in the list with the local findings kept for manual re-entry;
  no automatic overwrite.

### Data model (supabase_schema.sql additions, idempotent in the existing style)

- **`inspections`** table mirroring `seminars`: `id`, `application_id` (fk cascade),
  `inspector_id` (uuid → auth.users), `scheduled_at`, `location`, `notes`, `status`
  ('scheduled','in_progress','completed','cancelled'), `result` nullable ('pass','fail'),
  `findings` text, `created_at`, `completed_at`; index on `(application_id)` and `(inspector_id)`.
- `applications.status` CHECK extended with `inspection_scheduled`, `inspection_completed`
  (same do-$$ constraint-recreation pattern used for `seminar_scheduled`).
- `staff_members.role`: text not null default 'admin', check in ('admin','inspector').
  `is_staff()` unchanged — both roles are staff with the same RLS; role drives assignment
  dropdown and login routing.
- `uploaded_files.inspection_id`: nullable uuid fk → inspections(id) on delete cascade;
  inspection photos attach to the inspection (cascade with the application).
- `logs.actor_type` check extended with 'inspector'.
- RLS: one new `staff_all_inspections` policy (staff pattern as today); grant to authenticated.

### Code changes

- **js/db.js**: inspections CRUD mirroring the seminars functions — `scheduleInspection`,
  `fetchInspections`, `fetchInspectionById`, `updateInspection` (reassign/cancel/in_progress),
  `completeInspection`; offline demo store `INSPECTIONS_KEY` (same pattern as `SEMINARS_KEY`);
  demo-mode counterparts for each function.
- **js/inspections.js** (new, mirrors js/seminars.js): status/result config, badge classes,
  record normalization.
- **js/idb.js** (new): dependency-free IndexedDB promise wrapper for the inspector offline store.
- **sw.js** (new): precaches the inspector app shell; registered only from inspector.html so
  admin/applicant pages are unaffected.
- **manifest.webmanifest** (new) + link/icon entries on inspector.html for Add to Home Screen.
- **admin/inspections.html**: create / list / reassign / cancel; sidebar nav entry.
- **inspector.html** (mobile-first, reuses css/styles.css + auth.js guard): my-inspections list
  with local-state badges (pending sync / conflict), detail view with camera capture via
  `<input type="file" accept="image/*" capture="environment">`, offline draft save to IndexedDB,
  queued upload via existing `uploadFile()` (staff bearer tokens already work with
  `/api/uploads/sign` — js/db.js:93–94, api/_lib/auth.js `getActiveStaffUser`), start inspection
  (in_progress), mark done (result + findings), sync status + "Sync now".
- **admin/login.html** (+ js/auth.js): route by role after login.
- **status.html**: inspection schedule / completion info.
- **tests/**: inspection normalization + status-transition tests mirroring the seminars tests.

### What's left to the builder

- Exact UI copy and layout within the existing styles.css components.
- Whether admin/inspections.html lists applications via existing `fetchApplications` search
  or a dedicated reference-number lookup (either is fine; prefer reusing fetchApplications).
- Offline demo-mode fixtures for inspections (mirror how seminars demo data is seeded, if any).

## Limits / upgrade path

- Viewing the application's submitted documents requires connectivity (signed/private files are
  not precached in v1). Findings, photos captured on site, and marking done all work offline.
- First login and token refresh need connectivity; queued sync items retry when back online.
- If native distribution or background sync are needed later, wrap inspector.html with Capacitor
  — the sync queue and schema carry over unchanged.
