# Admin Notifications — Short Design (2026-12-28)

## Intent
Admins should see, inside the admin console, when applicants or inspectors change
applications — without watching the Logs page — plus at-a-glance badges on sidebar tabs.

## Goals
- In-app bell in the admin topbar listing recent applicant/inspector events.
- Unread badges on Applications, Inspections, and Reports tabs.
- Events covered: new application, payment receipt uploaded, additional documents
  uploaded, inspection photo uploaded, inspection completed, report/complaint submitted.

## Non-goals
- Email/push notification to admins (in-app only).
- Cross-device read state (per-account sync).

## Approach (chosen: A)
Reuse the existing `logs` table as the notification source.
- Most events already log: "Submitted application", "Submitted report or complaint",
  "Completed inspection".
- Missing events get server-side log writes in `api/uploads/complete.js`
  ("Uploaded payment receipt" / "Uploaded additional document" / "Uploaded inspection photo").
- "Submitted application" logging moves from the client (fires pre-OTP-verification)
  to `api/applications/verify-email.js`, so only real applications notify.

Rejected alternatives: dedicated `admin_notifications` table (schema + RLS + mark-read
API, ~3× code for cross-device read state); Supabase Realtime (needs replication
enabled, no demo-mode support). Polling every 30s is enough.

## Behavior
- Shared module `js/admin-notifications.js` loaded by all 10 admin pages:
  injects the bell into `.admin-topbar` and badge counts into sidebar links.
- Unread tracking: per-tab "last seen" timestamps in localStorage
  (`rhu_admin_seen`); opening a page marks its tab seen (applications.html and
  review.html → Applications tab; inspections.html → Inspections; reports.html → Reports).
- Bell dropdown: latest ~15 events with unread dots; click navigates
  (review.html?id=… when the log row has application_id, else the tab page);
  "Mark all read" clears every badge.
- Badge counts cap at "9+". Poll every 30s and on window focus.
- Demo/offline mode reads the same events from the localStorage logs store.

## Left to the builder
- Exact CSS classes/positioning; actor_identifier for upload log rows;
  file-name tag used to distinguish receipt vs additional document.
