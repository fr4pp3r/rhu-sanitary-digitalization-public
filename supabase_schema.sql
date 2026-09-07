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
    check (status in ('pending','for_payment','seminar_scheduled','approved','rejected','needs_revision'));
end $$;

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

-- ── Table: uploaded_files ────────────────────────────────────
create table if not exists public.uploaded_files (
  id             uuid        primary key default gen_random_uuid(),
  application_id uuid        not null references public.applications(id) on delete cascade,
  file_name      text        not null,
  file_url       text        not null,
  file_type      text        not null default '',
  created_at     timestamptz not null default now()
);

create index if not exists idx_uploaded_files_application_id
  on public.uploaded_files (application_id);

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
  actor_type       text         not null check (actor_type in ('admin','applicant')),
  actor_identifier text         not null,
  reference_number text,
  action           text         not null,
  details          jsonb        default '{}'::jsonb,
  created_at       timestamptz  not null default now()
);

-- Optional: index on created_at for faster recent logs retrieval
create index if not exists idx_logs_created_at
  on public.logs (created_at desc);

-- ============================================================
-- Row-Level Security (RLS)
-- ============================================================

alter table public.applications        enable row level security;
alter table public.application_details enable row level security;
alter table public.uploaded_files      enable row level security;
alter table public.feedback            enable row level security;
alter table public.report_complaints  enable row level security;
alter table public.service_types       enable row level security;
alter table public.logs             enable row level security;

-- ── Clients: can INSERT and read their own application by reference number ──

-- Anon / public can insert a new application
drop policy if exists "public_insert_applications" on public.applications;
create policy "public_insert_applications"
  on public.applications for insert
  with check (true);

-- Anon / public can insert application_details
drop policy if exists "public_insert_application_details" on public.application_details;
create policy "public_insert_application_details"
  on public.application_details for insert
  with check (true);

-- Anon / public can insert uploaded_files
drop policy if exists "public_insert_uploaded_files" on public.uploaded_files;
create policy "public_insert_uploaded_files"
  on public.uploaded_files for insert
  with check (true);

-- Anon / public can read a single application row (for status tracking)
-- They must supply the reference_number via the query; the policy allows it.
drop policy if exists "public_select_own_application" on public.applications;
create policy "public_select_own_application"
  on public.applications for select
  using (true);   -- further restricted in the app by the reference_number filter

drop policy if exists "public_select_application_details" on public.application_details;
create policy "public_select_application_details"
  on public.application_details for select
  using (true);

drop policy if exists "public_select_feedback" on public.feedback;
create policy "public_select_feedback"
  on public.feedback for select
  using (true);

drop policy if exists "public_insert_report_complaints" on public.report_complaints;
create policy "public_insert_report_complaints"
  on public.report_complaints for insert
  with check (true);

drop policy if exists "public_select_report_complaints" on public.report_complaints;
create policy "public_select_report_complaints"
  on public.report_complaints for select
  using (true);

drop policy if exists "public_select_seminars" on public.seminars;
create policy "public_select_seminars"
  on public.seminars for select
  using (true);

drop policy if exists "public_select_seminar_attendees" on public.seminar_attendees;
create policy "public_select_seminar_attendees"
  on public.seminar_attendees for select
  using (true);

-- Public can read service definitions to render the latest details.
drop policy if exists "public_select_service_types" on public.service_types;
create policy "public_select_service_types"
  on public.service_types for select
  using (true);

-- ── Admins: full access via Supabase Auth (authenticated role) ──

drop policy if exists "admin_all_applications" on public.applications;
create policy "admin_all_applications"
  on public.applications for all
  to authenticated
  using (true)
  with check (true);

drop policy if exists "admin_all_application_details" on public.application_details;
create policy "admin_all_application_details"
  on public.application_details for all
  to authenticated
  using (true)
  with check (true);

drop policy if exists "admin_all_uploaded_files" on public.uploaded_files;
create policy "admin_all_uploaded_files"
  on public.uploaded_files for all
  to authenticated
  using (true)
  with check (true);

drop policy if exists "admin_all_feedback" on public.feedback;
create policy "admin_all_feedback"
  on public.feedback for all
  to authenticated
  using (true)
  with check (true);

drop policy if exists "admin_all_report_complaints" on public.report_complaints;
create policy "admin_all_report_complaints"
  on public.report_complaints for all
  to authenticated
  using (true)
  with check (true);

drop policy if exists "admin_all_seminars" on public.seminars;
create policy "admin_all_seminars"
  on public.seminars for all
  to authenticated
  using (true)
  with check (true);

drop policy if exists "admin_all_seminar_attendees" on public.seminar_attendees;
create policy "admin_all_seminar_attendees"
  on public.seminar_attendees for all
  to authenticated
  using (true)
  with check (true);

drop policy if exists "admin_all_service_types" on public.service_types;
create policy "admin_all_service_types"
  on public.service_types for all
  to authenticated
  using (true)
  with check (true);

drop policy if exists "admin_all_logs" on public.logs;
create policy "admin_all_logs"
  on public.logs for all
  to authenticated
  using (true)
  with check (true);

-- ============================================================
-- Storage Bucket
-- Run the following SQL in the Supabase SQL Editor to create
-- the storage bucket and its access policies.
-- ============================================================

-- Create the bucket (idempotent)
insert into storage.buckets (id, name, public)
values ('applications', 'applications', true)
on conflict (id) do nothing;

-- Allow public uploads to the applications bucket
drop policy if exists "public_upload_applications" on storage.objects;
create policy "public_upload_applications"
  on storage.objects for insert
  with check (bucket_id = 'applications');

-- Allow public reads (for file previews / download links)
drop policy if exists "public_read_applications" on storage.objects;
create policy "public_read_applications"
  on storage.objects for select
  using (bucket_id = 'applications');

-- Admins can manage all files
drop policy if exists "admin_all_storage" on storage.objects;
create policy "admin_all_storage"
  on storage.objects for all
  to authenticated
  using (bucket_id = 'applications')
  with check (bucket_id = 'applications');
