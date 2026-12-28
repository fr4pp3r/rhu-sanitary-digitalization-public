# Manual Test Checklist — NARRA MHO Services Portal

Full-feature manual pass. Test in **demo mode first** (`npx serve .`, no Supabase SDK → localStorage store, OTP printed to browser console, emails logged to console), then repeat the marked ✦ items against the **Supabase + Vercel API** deployment.

Mark each item ✅ / ❌ / N/A. Log failures with page, steps, and console errors.

---

## 0. Environment setup
- [ ] `npx serve .` serves the app; no console errors on load; ES modules load (no `file://`).
- [ ] Demo banner/mode detected: data goes to localStorage `rhu_applications`.
- [ ] Open browser DevTools console now — OTP codes and email logs appear here in demo mode.

## 1. Public pages
### index.html
- [ ] 8 service cards render with correct names/icons.
- [ ] Each card links to `application.html?type=…` with the right type.
- [ ] Announcements section hidden when none exist; shows latest 3 when present.
- [ ] Report/Complaint form: submitting empty shows required-field errors; valid submit → success toast **with reference number**.
- [ ] Nav links work: Home / Track / Upload Documents / Admin; Citizen's Charter button; Track CTA.

### citizens-charter.html
- [ ] 8 poster cards (10A–10H) with fees in descriptions.
- [ ] Click thumb/button opens modal; closes via ✕, backdrop click, and Esc.
- [ ] Download link works.

## 2. Application submission (application.html)
- [ ] Invalid `?type=` → "Application Not Found" panel.
- [ ] **Step 1:** name/contact/email/address required; **email is mandatory** (submit blocked without it).
- [ ] **Step 2 (per service):** dynamic fields render per type; test one service fully per category:
  - [ ] Health card (yellow or green): category select drives **live fee recompute**; fee range shown until category picked.
  - [ ] Provisional / sanitary permit: category fees recompute.
  - [ ] Service with location fields: map pin drop, "Use my location" (GPS), clear pin; **value OR pin satisfies required**; offline fallback (typed address only).
- [ ] Service overview card shows fee, category fee schedule, required docs, process steps.
- [ ] **Step 3:** multi-file + drag-and-drop works; PDF/JPEG/PNG/DOC/DOCX accepted; disallowed type rejected; **>10 MB file rejected with toast**; image >400 KB auto-compressed; required documents enforced before continue.
- [ ] **Step 4:** review grid matches entries; terms checkbox gates Submit.
- [ ] **Step 5 (OTP):** submit → staging created; demo mode shows "code in console" toast and console has the 6-digit code.
  - [ ] Verify box disabled until 6 digits entered.
  - [ ] Wrong code → error toast; correct code → application created, **upload progress overlay "x of y"**, success panel with reference number + working Copy button.
  - [ ] Resend OTP: works, then **60 s cooldown** enforced.
  - [ ] OTP email failure path (demo: simulate by stopping log?) → `otp_sent:false` toast with Resend guidance. *(N/A in demo unless simulated.)*

## 3. Status tracking (status.html)
- [ ] Lookup **without** contact → blocked for new apps (legacy ref-only apps still work).
- [ ] Wrong reference + contact combo → error alert; correct pair → app loads.
- [ ] Status badge + 4-step timeline (Submitted → Under Review → current step → Release) matches app status.
- [ ] Details, feedback list, seminar card (when `seminar_scheduled`), inspection card (scheduled/completed with pass/fail + findings) render when applicable.
- [ ] **for_payment:** receipt upload (PDF/JPG/PNG, 10 MB, drag & drop), remove works, list auto-refetches after upload, existing receipts show View links.
- [ ] **approved + permit doc:** View Permit button opens it; `permit_format=physical` shows "physical pickup" note.

## 4. Update documents (update-documents.html)
- [ ] Lookup by ref + contact → app info card (ref, type, name, status badge).
- [ ] Pending docs list matches tracked fields (food_handlers_training, lab_results, hiv_seminar, deworming, xray, cbc, urinalysis, fecalysis, hepa_a, sputum) minus already-uploaded.
- [ ] All-uploaded state disables submit ("All documents uploaded!").
- [ ] Multi-file queue per field: dedupe, remove, per-file progress/✓/✗; partial failure reported; list auto-refreshes after upload.
- [ ] "Already Uploaded Files" links open; feedback messages visible; "Look Up Another" resets form.

## 5. Inspector app (inspector.html) ✦
- [ ] Login as role=inspector routes here (not dashboard); header shows email; Sign Out works.
- [ ] Connection bar: Online/Offline pill, pending-sync count, "Sync now" works.
- [ ] Only **own** inspections listed, sorted by date; badges show status/result/local state (draft/pending sync/conflict).
- [ ] Detail: applicant, ref, schedule, instructions; submitted requirements visible online.
- [ ] Findings textarea + Pass/Fail select; **Mark as Done blocked until result chosen**.
- [ ] Camera photo capture saves to IndexedDB immediately.
- [ ] Save Draft → local only; Mark as Done → pending_sync → auto-sync on completion.
- [ ] Go offline: draft + done still work; back online → auto-sync fires (also on `online` event and page load).
- [ ] **Conflict:** admin reassigns/cancels while inspector offline → conflict banner on next sync.

## 6. Admin — auth
- [ ] login.html: empty/invalid → errors; show-password toggle works.
- [ ] Non-staff or inactive account → error + sign-out; `?error=not_authorized` shows message.
- [ ] **Role routing:** inspector → inspector.html; admin → dashboard.html.
- [ ] Demo mode: auth bypass works (demo@local) — note it, since real mode must NOT bypass.
- [ ] Every admin page redirects to login when no session.
- [ ] Sign out from any admin page clears session and blocks Back-button reuse.

## 7. Admin — dashboard
- [ ] 8 stat cards correct vs actual data (total, pending, for payment, seminar, approved, rejected, needs revision, reports & complaints).
- [ ] Recent applications (8) with working Review links.
- [ ] Export CSV downloads valid file; Print Report shows print-only stats table.
- [ ] Reports & Complaints "View All" → reports.html.
- [ ] **Notification bell:** unread count, "9+" cap, dropdown lists events, click → correct `review.html?id=…`, Mark all read clears count; sidebar badges on Applications/Inspections/Reports update; updates within ~30 s poll.

## 8. Admin — applications list
- [ ] Search by name / ref / type (Enter and Apply button).
- [ ] Status filter (8 statuses incl. inspection_*) filters correctly.
- [ ] Pagination 15/page works; counts consistent.
- [ ] Status badges render; Review links work.

## 9. Admin — review page (review.html?id=)
- [ ] Ref, status badge, meta (fee incl. derived fee), details grid correct.
- [ ] Uploaded files: View opens signed URL; **Delete** asks confirm and removes row.
- [ ] Feedback: send message → appears in history; applicant sees it on status.html.
- [ ] Status select has **no** approve/reject options; Update asks confirm and applies; status change triggers applicant email (console in demo) — failure never blocks the action.
- [ ] **Seminar card** appears only for yellow/green health cards; setting type/date/location/notes sets `seminar_scheduled`.
- [ ] **Final Decision card:** permanent vs temporary (+ expiry date required for temporary), physical vs e-permit; Approve/Reject confirm modals; after decision the page is **locked** (dropdown/buttons hidden, 🔒 note).
- [ ] **Permit Document card** (approved only): upload/replace PDF/JPG/PNG/WEBP works.
- [ ] **Danger Zone:** Delete Application → confirm → redirected; app gone from list; storage files removed (✦ verify in Supabase Storage).

## 10. Admin — inspections
- [ ] Typeahead: ≥2 chars, debounced, keyboard nav; decided apps excluded.
- [ ] Inspector dropdown lists only role=inspector accounts.
- [ ] Create with missing fields → validation toasts; valid create appears in table with count badge.
- [ ] Status filter (scheduled/in_progress/completed/cancelled).
- [ ] Findings expand via `<details>`.
- [ ] Reassign select works; Reschedule (prompt) works; Cancel asks confirm.
- [ ] Reassign/Reschedule/Cancel **hidden** for completed/cancelled inspections.
- [ ] Scheduled inspection appears on applicant status page and inspector app (✦).

## 11. Admin — seminars
- [ ] Create seminar (type food handlers | HIV, date, location, notes) → appears in scheduled list; Select loads attendance panel.
- [ ] Applicant picker: excludes decided apps, type-mismatched apps, and already-added attendees.
- [ ] Add attendee → row appears; status select pending/present/absent persists; summary badge counts update.

## 12. Admin — services
- [ ] Stats correct (services, avg fee, total requirements, with steps).
- [ ] Editor: name/description required; icon; fee; **category fees** "Name | 120" lines with duplicate/invalid-line validation.
- [ ] Requirements/workflow one-per-line; **raw JSON fields & files** accepts valid JSON, rejects broken JSON.
- [ ] Live preview updates; Cancel discards; Restore This / Restore All Defaults ask confirm and restore.
- [ ] Save persists (localStorage + Supabase ✦) and public index/application pages reflect changes.

## 13. Admin — staff
- [ ] Create account: bad email / password <8 rejected; role Admin|Inspector selectable.
- [ ] New staff can log in and routes by role; inactive staff blocked.
- [ ] Table lists email, role badge, application count.

## 14. Admin — logs
- [ ] Search box filters; action filter lists "Submitted application"; 20/page pagination.
- [ ] Rows expandable → JSON details; columns: timestamp, actor, ref, action.
- [ ] Verified submissions and applicant uploads appear as log entries (per recent feature).

## 15. Admin — reports (reports & complaints)
- [ ] Search + type filter (all/report/complaint).
- [ ] Table: ref, type badge, reporter, contact, subject, date, status (new/reviewed/resolved) — matches submissions from §1.
- [ ] New report increments dashboard stat + notification badge.

## 16. End-to-end status journey (the spine — run once fully)
- [ ] Submit application (health card) → status `pending` visible to applicant.
- [ ] Admin: set `for_payment` → applicant sees payment step + uploads receipt → admin sees receipt.
- [ ] Admin: schedule seminar → applicant sees seminar card; mark attendance present.
- [ ] Admin: schedule inspection → inspector sees it; inspector submits Pass + findings → applicant sees inspection card.
- [ ] Admin: Final Decision Approve (temporary + expiry, e-permit) → lock engages; upload permit doc → applicant sees View Permit.
- [ ] Repeat a short path to **Reject** and to **needs_revision** (applicant sees feedback; uploads new docs via update-documents).
- [ ] Every transition sent exactly one applicant email (console log in demo); no duplicate spam.

## 17. Cross-cutting / API gates ✦
- [ ] `GET /api/status?reference=…` without `x-application-contact` on a protected app → rejected; with correct contact → 200.
- [ ] `POST /api/staff`, `POST /api/notify` without bearer token → 401; with active staff token → 200.
- [ ] `POST /api/uploads/sign` rejects disallowed MIME types / oversize.
- [ ] Unverified application never enters `applications` (staging only) until OTP verify.
- [ ] Supabase offline → localStorage fallback + `generateReferenceNumber()` still unique.
- [ ] Service worker (sw.js): offline reload of inspector app serves cached assets.

---

**Suggested order:** §0 → §1–4 (public) → §6–9 (admin core) → §16 (journey) → §10–15 → §5 (inspector) → §17 → repeat ✦ items on deployed env.
