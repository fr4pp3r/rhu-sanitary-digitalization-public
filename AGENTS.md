# AGENTS.md

- Run the app with `npx serve .` (ES modules require an HTTP server).
- Load Supabase JS SDK via `<script src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2"></script>`; otherwise the code falls back to a localStorage demo store (`rhu_applications`).
- Vercel deployment expects env vars `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` (see `.env.example`).
- API endpoints: `GET /api/status?reference=...` returns application status (requires `x-application-contact` header with contact number or email for protected applications); `POST /api/applications` stages a pending application and issues an email OTP (email required — nothing enters `applications` until verification); `POST /api/applications/verify-email` verifies the OTP and creates the application from its staging row; resend via `POST /api/applications/resend-otp`; `POST /api/staff` creates a staff account (active staff bearer token required); `POST /api/notify` emails an applicant about an application update (active staff bearer token required); upload flow uses `POST /api/uploads/sign` then `POST /api/uploads/complete` (uploads happen client-side after verification).
- Email delivery uses SMTP via `nodemailer` (Gmail App Password): env vars `SMTP_USER` (Gmail address) + `SMTP_PASS` (16-char App Password; 2-Step Verification required) + `MAIL_FROM_NAME`, with `SMTP_HOST`/`SMTP_PORT` defaulting to `smtp.gmail.com:465`; logs to console in demo mode.
- Applicant email notifications fire best-effort from `js/db.js` (`notifyApplicant`) after status changes, feedback, seminar scheduling, inspection scheduling/rescheduling, and inspection completion; email failures never block the admin action.
- `serve.json` disables clean URLs and trailing slashes – keep defaults when serving locally.
- Offline mode: when Supabase client is unavailable, `js/db.js` uses `localStorage` and generates reference numbers with `generateReferenceNumber()`.
- Application access: applications are protected by contact number or email (provided during submission). Status lookup requires reference number + `x-application-contact` header (contact number or email). Legacy applications without contact/email are accessible by reference number alone.
- Core client functions exported from `js/db.js`: `submitApplication`, `fetchApplications`, `fetchByReferenceNumber`, `fetchApplicationById`, `updateApplicationStatus`, `addFeedback`, `deleteApplicationFile`, `deleteApplication`, `uploadFile`, `fetchStats`, `fetchStaffMembers`, `createStaffAccount`.
- File upload: allowed MIME types are PDF, JPEG, PNG, WebP, DOC, DOCX; images >400KB are compressed before upload.
- Deleting an application also removes associated storage files via Supabase storage API.
- No build or lint scripts; the repo is pure static HTML/JS.