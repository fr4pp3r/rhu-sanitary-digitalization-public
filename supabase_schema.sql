-- ============================================================
-- NARRA MUNICIPAL HEALTH OFFICE Services Portal – Supabase Database Schema
-- Run this in the Supabase SQL Editor (Dashboard → SQL Editor)
-- ============================================================

-- ── Extensions ───────────────────────────────────────────────
create extension if not exists "pgcrypto";

-- ── Table: applications ──────────────────────────────────────
create table if not exists public.applications (
  id               uuid         primary key default gen_random_uuid(),
  reference_number text         not null unique,
  applicant_name   text         not null,
  contact_info     text         not null,
  application_type text         not null,
  fee_amount       numeric(12,2),
  fee_category     text,
  status           text         not null default 'pending'
                                check (status in ('pending','for_payment','seminar_scheduled','approved','rejected','needs_revision')),
  created_at       timestamptz  not null default now()
);

alter table public.applications add column if not exists fee_amount numeric(12,2);
alter table public.applications add column if not exists fee_category text;
alter table public.applications add column if not exists updated_at timestamptz not null default now();
alter table public.applications add column if not exists email text;
alter table public.applications add column if not exists otp_hash text
  check (otp_hash is null or otp_hash ~ '^[0-9a-f]{64}$');
alter table public.applications add column if not exists otp_expires_at timestamptz;
alter table public.applications add column if not exists email_verified boolean not null default false;
alter table public.applications add column if not exists permit_duration text;
alter table public.applications add column if not exists permit_expires_at date;
alter table public.applications add column if not exists permit_format text;

-- Existing databases may still have an older status CHECK constraint that
-- does not include seminar_scheduled. Recreate it with the latest values.
do $$
declare
  c record;
begin
  for c in
    select conname
    from pg_constraint
    where conrelid = 'public.applications'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%status%'
  loop
    execute format('alter table public.applications drop constraint %I', c.conname);
  end loop;

  alter table public.applications
    add constraint applications_status_check
    check (status in ('pending','for_payment','seminar_scheduled','approved','rejected','needs_revision','inspection_scheduled','inspection_completed'));
end $$;

-- ── Final decision lock ──────────────────────────────────────
-- Once a final decision (approved/rejected) is recorded the status is
-- permanent: every code path (seminar/inspection writes, direct SQL) is
-- blocked here at the database level. Updates that never mention the status
-- column (e.g. attaching the permit document) do not fire this trigger.
create or replace function public.enforce_final_status()
returns trigger
language plpgsql
as $$
begin
  if old.status in ('approved','rejected')
     and new.status is distinct from old.status then
    raise exception 'Application % has a final decision (%); the status can no longer be changed.',
      old.reference_number, old.status;
  end if;
  return new;
end $$;

drop trigger if exists applications_final_status_lock on public.applications;
create trigger applications_final_status_lock
  before update of status on public.applications
  for each row execute function public.enforce_final_status();

-- ── Table: pending_applications ──────────────────────────────
-- Staging for applications awaiting email OTP verification.
-- Rows are promoted into applications by the verify-email endpoint and
-- deleted; expired rows are pruned on each new submission. Server-only:
-- RLS enabled with no policies (service role bypasses RLS).
create table if not exists public.pending_applications (
  id               uuid         primary key default gen_random_uuid(),
  reference_number text         not null unique,
  email            text         not null,
  payload          jsonb        not null,
  otp_hash         text         check (otp_hash is null or otp_hash ~ '^[0-9a-f]{64}$'),
  otp_expires_at   timestamptz  not null,
  created_at       timestamptz  not null default now()
);

-- ── Table: application_details ───────────────────────────────
-- Flexible key-value rows for different application types
create table if not exists public.application_details (
  id             uuid  primary key default gen_random_uuid(),
  application_id uuid  not null references public.applications(id) on delete cascade,
  field_name     text  not null,
  field_value    text  not null default ''
);

create index if not exists idx_app_details_application_id
  on public.application_details (application_id);

-- ── Table: inspections ─────────────────────────────────────
-- Sanitary inspections scheduled by admin, executed by an assigned inspector.
-- Created before uploaded_files, whose inspection_id FK references this table.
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

create index if not exists idx_inspections_application_id
  on public.inspections (application_id);

create index if not exists idx_inspections_inspector_id
  on public.inspections (inspector_id, scheduled_at);

-- ── Table: uploaded_files ────────────────────────────────────
create table if not exists public.uploaded_files (
  id             uuid        primary key default gen_random_uuid(),
  application_id uuid        not null references public.applications(id) on delete cascade,
  file_name      text        not null,
  file_url       text        not null,
  file_type      text        not null default '',
  created_at     timestamptz not null default now()
);

alter table public.uploaded_files alter column file_url drop not null;
alter table public.uploaded_files add column if not exists storage_path text;
alter table public.uploaded_files add column if not exists file_size bigint
  check (file_size is null or file_size > 0);
alter table public.uploaded_files add column if not exists inspection_id uuid
  references public.inspections(id) on delete set null;

create index if not exists idx_uploaded_files_application_id
  on public.uploaded_files (application_id);

-- Digital copy of the issued permit/certificate, attached after approval.
-- Points at uploaded_files so the signed-upload pipeline and signed-URL
-- viewing work unchanged; deleting the file clears the reference.
alter table public.applications add column if not exists permit_document_id uuid
  references public.uploaded_files(id) on delete set null;

-- ── Table: upload_sessions ─────────────────────────────────
-- Short-lived, server-owned upload bindings. Browser roles have no direct access.
create table if not exists public.upload_sessions (
  id             uuid        primary key default gen_random_uuid(),
  application_id uuid        not null references public.applications(id) on delete cascade,
  storage_path   text        not null unique,
  file_name      text        not null,
  file_type      text        not null,
  file_size      bigint      not null check (file_size > 0 and file_size <= 10485760),
  status         text        not null default 'pending'
                               check (status in ('pending','completed','expired')),
  created_at     timestamptz not null default now(),
  completed_at   timestamptz
);

create index if not exists idx_upload_sessions_application_id
  on public.upload_sessions (application_id, created_at desc);

alter table public.upload_sessions add column if not exists inspection_id uuid;

-- ── Table: feedback ──────────────────────────────────────────
create table if not exists public.feedback (
  id             uuid        primary key default gen_random_uuid(),
  application_id uuid        not null references public.applications(id) on delete cascade,
  message        text        not null,
  created_at     timestamptz not null default now()
);

create index if not exists idx_feedback_application_id
  on public.feedback (application_id);

-- ── Table: report_complaints ─────────────────────────────────
create table if not exists public.report_complaints (
  id             uuid        primary key default gen_random_uuid(),
  reference_number text       not null unique,
  reporter_name   text        not null,
  contact_info    text        not null,
  complaint_type  text        not null default 'report'
                                check (complaint_type in ('report', 'complaint')),
  subject         text        not null,
  details         text        not null,
  status          text        not null default 'new'
                                check (status in ('new', 'reviewed', 'resolved')),
  created_at      timestamptz not null default now()
);

create index if not exists idx_report_complaints_created_at
  on public.report_complaints (created_at desc);

-- ── Table: announcements ─────────────────────────────────────
-- Public landing-page announcements. Staff manage them; everyone can read.
create table if not exists public.announcements (
  id         uuid        primary key default gen_random_uuid(),
  title      text        not null,
  body       text        not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_announcements_created_at
  on public.announcements (created_at desc);

-- ── Table: seminars ──────────────────────────────────────────
create table if not exists public.seminars (
  id             uuid        primary key default gen_random_uuid(),
  application_id uuid        references public.applications(id) on delete cascade,
  seminar_type   text        not null,
  scheduled_at   timestamptz not null,
  location       text        default '',
  notes          text        default '',
  status         text        not null default 'scheduled',
  created_at     timestamptz not null default now()
);

-- Existing databases keep old constraints even when using create table if not exists.
-- This migration allows standalone seminars not linked to a single application.
alter table public.seminars
  alter column application_id drop not null;

create index if not exists idx_seminars_application_id
  on public.seminars (application_id);

-- ── Table: seminar_attendees ─────────────────────────────────
create table if not exists public.seminar_attendees (
  id               uuid        primary key default gen_random_uuid(),
  seminar_id       uuid        not null references public.seminars(id) on delete cascade,
  application_id   uuid        not null references public.applications(id) on delete cascade,
  applicant_name   text        not null,
  reference_number text,
  status           text        not null default 'scheduled',
  created_at       timestamptz not null default now()
);

create index if not exists idx_seminar_attendees_seminar_id
  on public.seminar_attendees (seminar_id);

-- ── Table: service_types ──────────────────────────────────────
-- Stores editable service definitions used by the public and admin pages.
create table if not exists public.service_types (
  service_id  text        primary key,
  definition  jsonb       not null,
  updated_at  timestamptz not null default now()
);

-- ── Table: logs ───────────────────────────────────────────────
-- Stores audit trail of admin and applicant actions.
create table if not exists public.logs (
  id               uuid         primary key default gen_random_uuid(),
  actor_type       text         not null check (actor_type in ('admin','applicant','inspector')),
  actor_identifier text         not null,
  reference_number text,
  action           text         not null,
  details          jsonb        default '{}'::jsonb,
  created_at       timestamptz  not null default now()
);

-- Existing databases may still have an older actor_type CHECK without 'inspector'.
do $$
declare
  c record;
begin
  for c in
    select conname
    from pg_constraint
    where conrelid = 'public.logs'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%actor_type%'
  loop
    execute format('alter table public.logs drop constraint %I', c.conname);
  end loop;

  alter table public.logs
    add constraint logs_actor_type_check
    check (actor_type in ('admin','applicant','inspector'));
end $$;

-- Optional: index on created_at for faster recent logs retrieval
create index if not exists idx_logs_created_at
  on public.logs (created_at desc);

-- ── Table: staff_members ────────────────────────────────────
-- Explicit allow-list. Provision a user after creating the Supabase Auth account:
-- insert into public.staff_members (user_id, email)
-- select id, email from auth.users where email = 'staff@example.com';
create table if not exists public.staff_members (
  user_id    uuid        primary key references auth.users(id) on delete cascade,
  email      text        not null unique,
  active     boolean     not null default true,
  role       text        not null default 'admin' check (role in ('admin','inspector')),
  created_at timestamptz not null default now()
);

alter table public.staff_members add column if not exists role text
  not null default 'admin' check (role in ('admin','inspector'));

create or replace function public.is_staff()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.staff_members
    where user_id = auth.uid()
      and active
  );
$$;

revoke all on function public.is_staff() from public;
grant execute on function public.is_staff() to authenticated;

-- ============================================================
-- Row-Level Security (RLS)
-- ============================================================

alter table public.applications          enable row level security;
alter table public.application_details  enable row level security;
alter table public.uploaded_files       enable row level security;
alter table public.feedback              enable row level security;
alter table public.report_complaints     enable row level security;
alter table public.seminars              enable row level security;
alter table public.seminar_attendees     enable row level security;
alter table public.service_types         enable row level security;
alter table public.announcements          enable row level security;
alter table public.logs                   enable row level security;
alter table public.staff_members          enable row level security;
alter table public.upload_sessions        enable row level security;
alter table public.inspections            enable row level security;
alter table public.pending_applications   enable row level security;

revoke all on table
  public.applications,
  public.application_details,
  public.uploaded_files,
  public.feedback,
  public.report_complaints,
  public.seminars,
  public.seminar_attendees,
  public.service_types,
  public.announcements,
  public.logs,
  public.staff_members,
  public.upload_sessions,
  public.inspections,
  public.pending_applications
from anon, authenticated;

grant select on public.service_types to anon;
grant select on public.announcements to anon;
grant insert on public.report_complaints to anon;

grant select, insert, update, delete on
  public.applications,
  public.application_details,
  public.uploaded_files,
  public.feedback,
  public.report_complaints,
  public.seminars,
  public.seminar_attendees,
  public.service_types,
  public.announcements,
  public.logs,
  public.inspections
to authenticated;

grant select on public.staff_members to authenticated;

drop policy if exists "public_insert_applications" on public.applications;
drop policy if exists "public_insert_application_details" on public.application_details;
drop policy if exists "public_insert_uploaded_files" on public.uploaded_files;
drop policy if exists "public_select_own_application" on public.applications;
drop policy if exists "public_select_application_details" on public.application_details;
drop policy if exists "public_select_feedback" on public.feedback;
drop policy if exists "public_insert_report_complaints" on public.report_complaints;
drop policy if exists "public_select_report_complaints" on public.report_complaints;
drop policy if exists "public_select_seminars" on public.seminars;
drop policy if exists "public_select_seminar_attendees" on public.seminar_attendees;
drop policy if exists "public_select_service_types" on public.service_types;
drop policy if exists "admin_all_applications" on public.applications;
drop policy if exists "admin_all_application_details" on public.application_details;
drop policy if exists "admin_all_uploaded_files" on public.uploaded_files;
drop policy if exists "admin_all_feedback" on public.feedback;
drop policy if exists "admin_all_report_complaints" on public.report_complaints;
drop policy if exists "admin_all_seminars" on public.seminars;
drop policy if exists "admin_all_seminar_attendees" on public.seminar_attendees;
drop policy if exists "admin_all_service_types" on public.service_types;
drop policy if exists "admin_all_logs" on public.logs;
-- Current policy names: dropped so the script is re-runnable on a live database.
drop policy if exists "anon_insert_report_complaints" on public.report_complaints;
drop policy if exists "anon_select_service_types" on public.service_types;
drop policy if exists "anon_select_announcements" on public.announcements;
drop policy if exists "staff_all_applications" on public.applications;
drop policy if exists "staff_all_application_details" on public.application_details;
drop policy if exists "staff_all_uploaded_files" on public.uploaded_files;
drop policy if exists "staff_all_feedback" on public.feedback;
drop policy if exists "staff_all_report_complaints" on public.report_complaints;
drop policy if exists "staff_all_seminars" on public.seminars;
drop policy if exists "staff_all_seminar_attendees" on public.seminar_attendees;
drop policy if exists "staff_all_inspections" on public.inspections;
drop policy if exists "staff_all_service_types" on public.service_types;
drop policy if exists "staff_all_announcements" on public.announcements;
drop policy if exists "staff_all_logs" on public.logs;
drop policy if exists "staff_members_select" on public.staff_members;

create policy "anon_insert_report_complaints"
  on public.report_complaints for insert
  to anon
  with check (true);

create policy "anon_select_service_types"
  on public.service_types for select
  to anon
  using (true);

create policy "anon_select_announcements"
  on public.announcements for select
  to anon
  using (true);

create policy "staff_all_applications"
  on public.applications for all
  to authenticated
  using (public.is_staff())
  with check (public.is_staff());

create policy "staff_all_application_details"
  on public.application_details for all
  to authenticated
  using (public.is_staff())
  with check (public.is_staff());

create policy "staff_all_uploaded_files"
  on public.uploaded_files for all
  to authenticated
  using (public.is_staff())
  with check (public.is_staff());

create policy "staff_all_feedback"
  on public.feedback for all
  to authenticated
  using (public.is_staff())
  with check (public.is_staff());

create policy "staff_all_report_complaints"
  on public.report_complaints for all
  to authenticated
  using (public.is_staff())
  with check (public.is_staff());

create policy "staff_all_seminars"
  on public.seminars for all
  to authenticated
  using (public.is_staff())
  with check (public.is_staff());

create policy "staff_all_seminar_attendees"
  on public.seminar_attendees for all
  to authenticated
  using (public.is_staff())
  with check (public.is_staff());

create policy "staff_all_inspections"
  on public.inspections for all
  to authenticated
  using (public.is_staff())
  with check (public.is_staff());

create policy "staff_all_service_types"
  on public.service_types for all
  to authenticated
  using (public.is_staff())
  with check (public.is_staff());

create policy "staff_all_announcements"
  on public.announcements for all
  to authenticated
  using (public.is_staff())
  with check (public.is_staff());

create policy "staff_all_logs"
  on public.logs for all
  to authenticated
  using (public.is_staff())
  with check (public.is_staff());

create policy "staff_members_select"
  on public.staff_members for select
  to authenticated
  using (user_id = auth.uid() or public.is_staff());

-- upload_sessions is intentionally policy-free: only the service-role API may use it.

-- ============================================================
-- Storage Bucket
--
-- On a database that already has a PUBLIC 'applications' bucket, the flip
-- below breaks every previously issued object URL. Re-point each existing
-- uploaded_files.storage_path before or right after running it. Object data is
-- not migrated here because SQL cannot copy binaries between buckets.
-- ============================================================

insert into storage.buckets (id, name, public)
values ('applications', 'applications', false)
on conflict (id) do update set public = false;

drop policy if exists "public_upload_applications" on storage.objects;
drop policy if exists "public_read_applications" on storage.objects;
drop policy if exists "admin_all_storage" on storage.objects;
drop policy if exists "staff_all_application_storage" on storage.objects;

create policy "staff_all_application_storage"
  on storage.objects for all
  to authenticated
  using (bucket_id = 'applications' and public.is_staff())
  with check (bucket_id = 'applications' and public.is_staff());
