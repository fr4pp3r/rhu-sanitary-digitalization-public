# Admin Notifications Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Surface applicant/inspector application events to admins as a topbar bell plus unread badges on the Applications / Inspections / Reports sidebar tabs.

**Architecture:** Reuse the existing `logs` table as the notification source. Add the two missing server-side log writes (email-verified application creation, file uploads), then a shared `js/admin-notifications.js` module that every admin page loads: it polls logs every 30s, tracks per-tab "last seen" in localStorage, and renders badges + bell from pure exported helpers.

**Tech Stack:** Vanilla ES modules, Supabase JS v2 (client + service-role API handlers on Vercel), Node built-in test runner.

**Spec:** `docs/superpowers/specs/2026-12-28-admin-notifications-design.md`

## Global Constraints

- Pure static HTML/JS; no build or lint scripts (`AGENTS.md`). Serve with `npx serve .`.
- No new npm dependencies; no schema changes to `supabase_schema.sql`.
- Demo/offline parity: the module must work from the localStorage logs store when Supabase is unavailable.
- Exact notify action strings (used as both log `action` values and notification filters): `Submitted application`, `Uploaded payment receipt`, `Uploaded additional document`, `Uploaded inspection photo`, `Completed inspection`, `Submitted report or complaint`.
- Log writes in API handlers are best-effort: a failed log insert must warn and never fail the request.
- Test command: `node --test tests/` from repo root.

## Review Focus

1. Staff permit uploads from review.html must never badge Applications → `classifyUploadEvent` test in Task 2 + `describeLogEvent` null test in Task 1.
2. Legacy log rows whose `details` lack `application_id` must deep-link to the tab page, not a broken review link → `describeLogEvent` test in Task 1.
3. Malformed rows (`details: null`, unknown action) must be skipped, never throw → `describeLogEvent` test in Task 1.
4. Badge counts above 9 render as "9+" → `formatBadgeCount` test in Task 1.

---

### Task 1: Pure event mapping + unread computation

**Files:**
- Create: `js/admin-notifications.js` (helpers now; runtime added in Task 3)
- Test: `tests/admin-notifications.test.mjs`

**Interfaces:**
- Consumes: nothing (pure).
- Produces (Task 3 relies on these exactly):
  - `NOTIFY_ACTIONS` — map of the 6 action strings → `{ tab, icon }`; `tab` ∈ `applications | inspections | reports`.
  - `describeLogEvent(row) -> { tab, icon, text, href } | null`
  - `computeUnread(rows, seen) -> { counts: {applications,inspections,reports}, items: Array<{id,tab,icon,text,href,createdAtMs}> }` (rows expected newest-first; items keep that order)
  - `formatBadgeCount(n) -> string` — `'9+'` when `n > 9`, else `String(n)`

- [ ] **Step 1: Write the failing test** `tests/admin-notifications.test.mjs`

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { describeLogEvent, computeUnread, formatBadgeCount } from '../js/admin-notifications.js';

const log = (over = {}) => ({
  id: 'l1', actor_type: 'applicant', actor_identifier: 'Juan',
  reference_number: 'SP-20261228-AAA111', action: 'Submitted application',
  details: { application_id: 'app-1', application_type: 'sanitary_permit_new' },
  created_at: '2026-12-28T10:00:00Z', ...over,
});

test('maps each notifying action to its tab and description', () => {
  const ev = describeLogEvent(log());
  assert.equal(ev.tab, 'applications');
  assert.match(ev.text, /Juan/);
  assert.equal(describeLogEvent(log({ action: 'Uploaded payment receipt', details: {} })).tab, 'applications');
  assert.equal(describeLogEvent(log({ action: 'Uploaded additional document', details: {} })).tab, 'applications');
  assert.equal(describeLogEvent(log({ action: 'Completed inspection', details: { result: 'pass' } })).tab, 'inspections');
  assert.equal(describeLogEvent(log({ action: 'Uploaded inspection photo', details: {} })).tab, 'inspections');
  assert.equal(describeLogEvent(log({ action: 'Submitted report or complaint', details: {} })).tab, 'reports');
});

test('completed inspection description shows the result', () => {
  assert.match(describeLogEvent(log({ action: 'Completed inspection', details: { result: 'fail' } })).text, /FAILED/);
  assert.match(describeLogEvent(log({ action: 'Completed inspection', details: { result: 'pass' } })).text, /PASSED/);
});

test('ignores non-notifying and malformed rows', () => {
  assert.equal(describeLogEvent(log({ action: 'Updated application status to approved' })), null);
  assert.equal(describeLogEvent(log({ action: 'Uploaded permit document' })), null);
  assert.equal(describeLogEvent(log({ action: 'Created announcement' })), null);
  assert.equal(describeLogEvent(log({ details: null })), null);
  assert.equal(describeLogEvent(null), null);
});

test('application events deep-link to review when application_id exists', () => {
  assert.equal(describeLogEvent(log()).href, 'review.html?id=app-1');
  assert.equal(describeLogEvent(log({ details: {} })).href, 'applications.html');
  assert.equal(describeLogEvent(log({ action: 'Submitted report or complaint', details: {} })).href, 'reports.html');
});

test('computeUnread counts only events newer than the tab timestamp', () => {
  const rows = [
    log({ id: 'a', created_at: '2026-12-28T10:00:00Z' }),
    log({ id: 'b', action: 'Completed inspection', details: { result: 'fail' }, created_at: '2026-12-28T11:00:00Z' }),
    log({ id: 'c', action: 'Submitted report or complaint', details: {}, created_at: '2026-12-28T09:00:00Z' }),
  ];
  const seen = { reports: Date.parse('2026-12-28T09:30:00Z') };
  const { counts, items } = computeUnread(rows, seen);
  assert.deepEqual(counts, { applications: 1, inspections: 1, reports: 0 });
  assert.deepEqual(items.map(i => i.id), ['a', 'b']);
});

test('badge counts cap at 9+', () => {
  assert.equal(formatBadgeCount(3), '3');
  assert.equal(formatBadgeCount(9), '9');
  assert.equal(formatBadgeCount(10), '9+');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/admin-notifications.test.mjs`
Expected: FAIL (cannot find module `../js/admin-notifications.js`)

- [ ] **Step 3: Implement the four exports in `js/admin-notifications.js`**

Header comment: "Admin console notifications: sourced from the logs table." Import nothing yet. Bodies: `describeLogEvent` looks up `NOTIFY_ACTIONS[row?.action]` (null when missing), builds `text` from `row.actor_identifier` / `row.reference_number` / `row.details || {}` per action (submission: `"{actor} submitted a new application — {type} · {ref}"`; receipt/doc/photo: `"{action text} for {ref}"`; completed inspection: `"Inspection completed for {ref} — PASSED|FAILED"`; report: `"{actor} submitted a {report|complaint}"`), and `href` = `review.html?id=${details.application_id}` for the three application-tab events, else the tab page. `computeUnread` keeps rows whose `Date.parse(created_at)` is strictly greater than `seen[tab] || 0`. No DOM code in this task.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/admin-notifications.test.mjs`
Expected: PASS (all)

- [ ] **Step 5: Commit**

```bash
git add tests/admin-notifications.test.mjs js/admin-notifications.js
git commit -m "Add notification event mapping helpers"
```

### Task 2: Server-side event logging

**Files:**
- Modify: `api/applications/verify-email.js` (log "Submitted application" when the staging row is promoted)
- Modify: `api/uploads/complete.js` (log receipt / additional doc / inspection photo / permit uploads)
- Modify: `js/db.js` (drop the client-side pre-verification "Submitted application" log)
- Test: `tests/uploads-sign.test.mjs` (add `classifyUploadEvent` tests)

**Interfaces:**
- Consumes: Task 1's `NOTIFY_ACTIONS` action strings (as literal strings here).
- Produces: log rows with the exact action strings above; uploads/complete exports `classifyUploadEvent({ isStaff, inspectionId, fileName }) -> { action, actor_type }` following the existing exported-helper test convention (`expandPendingApplication`).

- [ ] **Step 1: Write the failing tests** — add to `tests/uploads-sign.test.mjs`

```js
const { classifyUploadEvent } = require('../api/uploads/complete.js');

test('applicant receipt upload classifies as payment receipt notification', () => {
  assert.deepEqual(
    classifyUploadEvent({ isStaff: false, inspectionId: null, fileName: 'SP-20261228-AAA111-receipt-1767890123456.pdf' }),
    { action: 'Uploaded payment receipt', actor_type: 'applicant' });
});

test('applicant requirement upload classifies as additional document', () => {
  assert.deepEqual(
    classifyUploadEvent({ isStaff: false, inspectionId: null, fileName: 'SP-20261228-AAA111-valid-id-1767890123456.jpg' }),
    { action: 'Uploaded additional document', actor_type: 'applicant' });
});

test('inspector photo upload classifies as inspection photo', () => {
  assert.deepEqual(
    classifyUploadEvent({ isStaff: true, inspectionId: 'insp-1', fileName: 'SP-20261228-AAA111-site-photo-1767890123456.jpg' }),
    { action: 'Uploaded inspection photo', actor_type: 'inspector' });
});

test('staff permit upload is never a notification action', () => {
  const cls = classifyUploadEvent({ isStaff: true, inspectionId: null, fileName: 'SP-20261228-AAA111-permit-1767890123456.pdf' });
  assert.equal(cls.action, 'Uploaded permit document');
  assert.equal(cls.actor_type, 'admin');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/uploads-sign.test.mjs`
Expected: FAIL (`classifyUploadEvent` is not exported)

- [ ] **Step 3: Implement `classifyUploadEvent` in `api/uploads/complete.js`**

```js
function classifyUploadEvent({ isStaff, inspectionId, fileName }) {
  const segments = String(fileName || '').replace(/\.[^.]+$/, '').split('-');
  const fieldTag = segments.length >= 3 ? segments[segments.length - 2] : '';
  return {
    action: inspectionId ? 'Uploaded inspection photo'
      : isStaff ? 'Uploaded permit document'
      : fieldTag === 'receipt' ? 'Uploaded payment receipt'
      : 'Uploaded additional document',
    actor_type: isStaff ? (inspectionId ? 'inspector' : 'admin') : 'applicant',
  };
}
module.exports.classifyUploadEvent = classifyUploadEvent;
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/uploads-sign.test.mjs`
Expected: PASS (all)

- [ ] **Step 5: Wire the log writes**

In `api/uploads/complete.js`: add `reference_number` to the appRow select; after the successful `uploaded_files` insert (before `sendJson`), best-effort insert into `logs`:
`{ actor_type: cls.actor_type, actor_identifier: access.staffUser?.email || appRow.contact_info || 'unknown', reference_number: appRow.reference_number || null, action: cls.action, details: { application_id: session.application_id, file_name: session.file_name } }` — warn on `error`, never fail the request.

In `api/applications/verify-email.js`: after the staging-row delete, best-effort insert:
`{ actor_type: 'applicant', actor_identifier: created.applicant_name, reference_number: created.reference_number, action: 'Submitted application', details: { application_id: created.id, application_type: created.application_type } }` — warn on `error`.

In `js/db.js` `submitApplication`: delete the API-branch `await logPublicAction('Submitted application', …)` block (keep the demo-path one).

- [ ] **Step 6: Run the full suite**

Run: `node --test tests/`
Expected: PASS (no regressions)

- [ ] **Step 7: Commit**

```bash
git add api/applications/verify-email.js api/uploads/complete.js js/db.js tests/uploads-sign.test.mjs
git commit -m "Log applicant uploads and verified submissions server-side"
```

### Task 3: Console UI — bell, badges, wiring

**Files:**
- Modify: `js/admin-notifications.js` (runtime)
- Modify: `css/styles.css` (badge + bell styles)
- Modify: `admin/announcements.html`, `admin/applications.html`, `admin/dashboard.html`, `admin/inspections.html`, `admin/logs.html`, `admin/reports.html`, `admin/review.html`, `admin/seminars.html`, `admin/staff.html`, `admin/services.html` (one script tag each)

**Interfaces:**
- Consumes: Task 1 exports; `getSupabaseClient` from `js/supabase.js`; `loadLocal`/`saveLocal` from `js/utils.js` (same signatures db.js uses); localStorage `rhu_logs` (db.js demo store shape: rows with `action`, `created_at`).
- Produces: `<script type="module" src="../js/admin-notifications.js"></script>` on every admin page with a sidebar; DOM: `.notif-bell`, `.notif-panel`, `.notif-item`, `.nav-badge`.

- [ ] **Step 1: Add the runtime to `js/admin-notifications.js`**

Keys: seen map under `rhu_admin_seen` (`{applications, inspections, reports}` → epoch ms), poll every 30000ms plus on window `focus`, fetch latest 50 rows via `logs.select('*').in('action', Object.keys(NOTIFY_ACTIONS)).order('created_at', {ascending:false}).limit(50)`, demo fallback filters/sorts/slices `loadLocal('rhu_logs', [])`. Behavior:
- Guard: run only when `document.querySelector('.sidebar-nav')` exists (module scripts execute after parse; no DOMContentLoaded needed).
- On load, mark the current page's tab seen (`applications.html`/`review.html` → applications; `inspections.html` → inspections; `reports.html` → reports; others → none).
- Badges: for each tab, find `a[href$="{page}"]` inside `.sidebar-nav`; append `<span class="nav-badge">{formatBadgeCount(n)}</span>` when n > 0, remove stale ones otherwise.
- Bell: append once into `.admin-topbar` a wrapper with a 🔔 button (dot shows total unread via `formatBadgeCount`) and a hidden dropdown panel; panel lists latest events (unread ones highlighted, newest first): icon, text, relative/short time; item click → `event.href` via `window.location.href`; footer button "Mark all read" sets all three tabs seen to `Date.now()`; outside click / Escape closes the panel.
- All failures (query errors, missing nodes) warn once and render nothing — never throw.

- [ ] **Step 2: Add styles to `css/styles.css`**

Append an "Admin notifications" section near the admin styles: `.notif-wrap` (relative), `.notif-bell` (borderless icon button, hover surface, `position:relative`), `.notif-count` (absolute red pill, 16px), `.nav-badge` (red pill, margin-left:auto so it right-aligns in sidebar links), `.notif-panel` (absolute right dropdown, ~320px, max-height with scroll, shadow, z-index above content), `.notif-head` + `.notif-mark-read`, `.notif-item` (+ `.unread` tint), `.notif-empty`. Use existing CSS variables (`--gray-*`, `--danger` if present — check `:root`); no new fonts or icon libs.

- [ ] **Step 3: Wire the 10 admin pages**

In each listed `admin/*.html`, immediately before the existing `<script type="module" src="../js/site.js"></script>` line add:
`<script type="module" src="../js/admin-notifications.js"></script>`

- [ ] **Step 4: Verify**

Run: `node --test tests/` → PASS.
Run: `npx serve .` (background) → `GET /admin/applications.html` and `/js/admin-notifications.js` return 200; module parses (its import by the test already proves syntax).
Manual smoke is the user's: submit a demo application / upload a receipt in a second tab and confirm the badge appears within 30s.

- [ ] **Step 5: Commit**

```bash
git add js/admin-notifications.js css/styles.css admin/
git commit -m "Add admin notification bell and tab badges"
```
