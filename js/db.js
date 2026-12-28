/**
 * db.js
 * Data-access layer.
 *
 * When Supabase is configured (SUPABASE_URL replaced with real values) every
 * call talks to the real database.  When Supabase is NOT available the module
 * falls back to an in-browser localStorage demo store so the UI is fully
 * functional without a backend during Phase 1 development.
 */

import { getSupabaseClient } from './supabase.js';
import { generateReferenceNumber, saveLocal, loadLocal, generateOtp, otpMatches, getOtpExpiryTimestamp, isOtpNotExpired } from './utils.js';
import { normalizeInspectionRecord, INSPECTION_SCHEDULED_STATUS, INSPECTION_COMPLETED_STATUS } from './inspections.js';

// ─── Demo / offline store ─────────────────────────────────────────────────────
const STORE_KEY = 'rhu_applications';
const REPORT_COMPLAINTS_KEY = 'rhu_report_complaints';
const SEMINARS_KEY = 'rhu_seminars';
const SEMINAR_ATTENDEES_KEY = 'rhu_seminar_attendees';
const ANNOUNCEMENTS_KEY = 'rhu_announcements';
const INSPECTIONS_KEY = 'rhu_inspections';
const STAFF_KEY = 'rhu_staff_members';
const API_BASE = '/api';
const CONTACT_STORE_KEY = 'rhu_application_contacts';
const ALLOWED_UPLOAD_MIME_TYPES = new Set([
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
]);
const IMAGE_COMPRESSION_THRESHOLD_BYTES = 400 * 1024;
const IMAGE_MAX_DIMENSION = 1400;
const IMAGE_JPEG_QUALITY = 0.78;

function _loadStore() { return loadLocal(STORE_KEY, []); }
function _saveStore(rows) { saveLocal(STORE_KEY, rows); }
function _loadReportComplaints() { return loadLocal(REPORT_COMPLAINTS_KEY, []); }
function _saveReportComplaints(rows) { saveLocal(REPORT_COMPLAINTS_KEY, rows); }
function _loadSeminars() { return loadLocal(SEMINARS_KEY, []); }
function _saveSeminars(rows) { saveLocal(SEMINARS_KEY, rows); }
function _loadSeminarAttendees() { return loadLocal(SEMINAR_ATTENDEES_KEY, []); }
function _saveSeminarAttendees(rows) { saveLocal(SEMINAR_ATTENDEES_KEY, rows); }
function _loadAnnouncements() { return loadLocal(ANNOUNCEMENTS_KEY, []); }
function _saveAnnouncements(rows) { saveLocal(ANNOUNCEMENTS_KEY, rows); }
function _loadInspections() { return loadLocal(INSPECTIONS_KEY, []); }
function _saveInspections(rows) { saveLocal(INSPECTIONS_KEY, rows); }
function _loadStaff() { return loadLocal(STAFF_KEY, []); }
function _saveStaff(rows) { saveLocal(STAFF_KEY, rows); }

// Logs store key for offline mode
const LOGS_KEY = 'rhu_logs';
function _loadLogs() { return loadLocal(LOGS_KEY, []); }
function _saveLogs(logs) { saveLocal(LOGS_KEY, logs); }

function normalizeReferenceNumber(value) {
  return String(value || '').trim().toUpperCase();
}

// Approved/rejected are final decisions: they can never be changed again.
function isFinalDecision(status) {
  return status === 'approved' || status === 'rejected';
}

async function getApplicationStatus(id) {
  const sb = getSupabaseClient();
  if (sb) {
    const { data } = await sb.from('applications').select('status').eq('id', id).single();
    return data?.status || null;
  }
  return _loadStore().find(row => row.id === id)?.status || null;
}

function loadApplicantContacts() {
  try {
    const value = globalThis.localStorage?.getItem(CONTACT_STORE_KEY);
    const parsed = value ? JSON.parse(value) : {};
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function getApplicantContact(referenceNumber) {
  const reference = normalizeReferenceNumber(referenceNumber);
  const contacts = loadApplicantContacts();
  const value = contacts[reference];
  return typeof value === 'string' ? value : '';
}

function saveApplicantContact(referenceNumber, contact) {
  const reference = normalizeReferenceNumber(referenceNumber);
  const normalizedContact = String(contact || '').trim().toLowerCase();
  if (!reference || !normalizedContact) return;

  try {
    const contacts = loadApplicantContacts();
    contacts[reference] = normalizedContact;
    globalThis.localStorage?.setItem(CONTACT_STORE_KEY, JSON.stringify(contacts));
  } catch {
    return;
  }
}

async function buildApiHeaders(referenceNumber = '', applicantContact = '') {
  const headers = { 'Content-Type': 'application/json' };
  if (applicantContact) headers['x-application-contact'] = applicantContact;

  const sb = getSupabaseClient();
  if (sb) {
    const { data } = await sb.auth.getSession();
    const accessToken = data?.session?.access_token;
    if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  }

  return headers;
}

/**
 * Best-effort email notification to the applicant about an application
 * update (POST /api/notify). Never blocks or fails the calling action.
 * @param {{ type: string, title: string, lines?: string[] }} event
 * @param {{ referenceNumber?: string, applicationId?: string }} target
 */
function notifyApplicant(event, { referenceNumber = '', applicationId = '' } = {}) {
  if (!referenceNumber && !applicationId) return;
  const payload = { event };
  if (referenceNumber) payload.reference_number = referenceNumber;
  if (applicationId) payload.application_id = applicationId;

  buildApiHeaders()
    .then(headers => fetch(`${API_BASE}/notify`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    }))
    .then(resp => {
      if (!resp.ok) console.warn('notifyApplicant skipped (endpoint):', resp.status);
    })
    .catch(error => console.warn('notifyApplicant failed:', error));
}

/**
 * Log an admin action.
 * @param {string} action - Short description of action.
 * @param {object} [details] - Additional context stored as JSON.
 */
async function logAdminAction(action, details = {}) {
  const sb = getSupabaseClient();
  const { data } = (sb ? await sb.auth.getSession() : {}) ?? {};
  const actor = data?.session?.user?.email || 'unknown';
  const payload = {
    actor_type: 'admin',
    actor_identifier: actor,
    action,
    details,
  };

  if (sb) {
    const { error } = await sb.from('logs').insert(payload);
    return { error };
  }

  const logs = _loadLogs();
  logs.push({
    id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()),
    created_at: new Date().toISOString(),
    ...payload,
  });
  _saveLogs(logs);
  return { error: null };
}

/**
 * Log a public/applicant action.
 * @param {string} action - Description.
 * @param {string} applicantName - Name of applicant.
 * @param {string} [referenceNumber] - Reference number if applicable.
 * @param {object} [details] - Extra data.
 */
async function logPublicAction(action, applicantName, referenceNumber = null, details = {}) {
  // Try server‑side logging via Vercel API first
  try {
    const resp = await fetch(`${API_BASE}/logs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, applicantName, referenceNumber, details }),
    });
    if (!resp.ok) {
      console.warn('logPublicAction failed (vercel endpoint):', resp.status);
    }
  } catch (e) {
    console.warn('logPublicAction network error:', e);
  }

  // Fallback to local demo storage (unchanged behaviour)
  const sb = getSupabaseClient();
  if (sb) {
    // client with anon key cannot insert, so we silently ignore errors
    return { error: null };
  }

  const logs = _loadLogs();
  logs.push({
    id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()),
    created_at: new Date().toISOString(),
    actor_type: 'applicant',
    actor_identifier: applicantName,
    reference_number: referenceNumber,
    action,
    details,
  });
  _saveLogs(logs);
  return { error: null };
}

/**
 * Fetch logs for admin view.
 * @param {object} opts - Options: { page=1, perPage=20 }
 */
async function fetchLogs({ page = 1, perPage = 20 } = {}) {
  const sb = getSupabaseClient();
  if (sb) {
    const { data, error } = await sb
      .from('logs')
      .select('*')
      .order('created_at', { ascending: false })
      .range((page - 1) * perPage, page * perPage - 1);
    return { data, error };
  }

  const all = _loadLogs().sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  const slice = all.slice((page - 1) * perPage, page * perPage);
  return { data: slice, error: null };
}

async function submitReportComplaint(payload = {}) {
  const normalized = {
    reporter_name: String(payload.reporter_name || '').trim(),
    contact_info: String(payload.contact_info || '').trim(),
    complaint_type: String(payload.complaint_type || 'report').trim().toLowerCase(),
    subject: String(payload.subject || '').trim(),
    details: String(payload.details || '').trim(),
  };

  if (!normalized.reporter_name || !normalized.contact_info || !normalized.subject || !normalized.details) {
    return { data: null, error: { message: 'Please complete all required fields.' } };
  }

  if (!['report', 'complaint'].includes(normalized.complaint_type)) {
    normalized.complaint_type = 'report';
  }

  const reference_number = `RC-${new Date().getFullYear()}${String(new Date().getMonth() + 1).padStart(2, '0')}${String(new Date().getDate()).padStart(2, '0')}-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;

  const sb = getSupabaseClient();
  if (sb) {
    // Anon holds INSERT only on report_complaints, so a chained .select() would fail under RLS.
    const { data, error } = await sb
      .from('report_complaints')
      .insert({
        reference_number,
        reporter_name: normalized.reporter_name,
        contact_info: normalized.contact_info,
        complaint_type: normalized.complaint_type,
        subject: normalized.subject,
        details: normalized.details,
        status: 'new',
      });

    if (error) return { data: null, error };

    const record = {
      id: data?.id || (crypto.randomUUID ? crypto.randomUUID() : String(Date.now())),
      reference_number,
      reporter_name: normalized.reporter_name,
      contact_info: normalized.contact_info,
      complaint_type: normalized.complaint_type,
      subject: normalized.subject,
      details: normalized.details,
      status: 'new',
      created_at: data?.created_at || new Date().toISOString(),
    };

    await logPublicAction('Submitted report or complaint', normalized.reporter_name, reference_number, {
      complaint_type: normalized.complaint_type,
      subject: normalized.subject,
    });
    return { data: normalizeReportComplaintRecord(record), error: null };
  }

  const rows = _loadReportComplaints();
  const record = {
    id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()),
    reference_number,
    reporter_name: normalized.reporter_name,
    contact_info: normalized.contact_info,
    complaint_type: normalized.complaint_type,
    subject: normalized.subject,
    details: normalized.details,
    status: 'new',
    created_at: new Date().toISOString(),
  };
  rows.push(record);
  _saveReportComplaints(rows);

  await logPublicAction('Submitted report or complaint', normalized.reporter_name, reference_number, {
    complaint_type: normalized.complaint_type,
    subject: normalized.subject,
  });

  return { data: normalizeReportComplaintRecord(record), error: null };
}

async function fetchReportComplaints({ search = '', type = 'all', page = 1, perPage = 15 } = {}) {
  const sb = getSupabaseClient();
  if (sb) {
    let query = sb.from('report_complaints').select('*').order('created_at', { ascending: false });
    if (type && type !== 'all') query = query.eq('complaint_type', type);
    if (search) {
      query = query.or(
        `reporter_name.ilike.%${search}%,contact_info.ilike.%${search}%,subject.ilike.%${search}%,reference_number.ilike.%${search}%`
      );
    }
    const { data, error } = await query.range((page - 1) * perPage, page * perPage - 1);
    return { data: data || [], error };
  }

  let rows = _loadReportComplaints();
  if (type && type !== 'all') rows = rows.filter(row => (row.complaint_type || 'report') === type);
  if (search) {
    const q = search.toLowerCase();
    rows = rows.filter(row =>
      (row.reporter_name || '').toLowerCase().includes(q) ||
      (row.contact_info || '').toLowerCase().includes(q) ||
      (row.subject || '').toLowerCase().includes(q) ||
      (row.reference_number || '').toLowerCase().includes(q)
    );
  }
  rows = [...rows].reverse();
  const start = (page - 1) * perPage;
  return { data: rows.slice(start, start + perPage), error: null };
}

// ─── Announcements ───────────────────────────────────────────────────────────

/**
 * List public announcements, newest first.
 * @param {{ limit?: number }} options - omit limit to return all (admin list).
 */
async function fetchAnnouncements({ limit } = {}) {
  const sb = getSupabaseClient();

  if (sb) {
    let query = sb.from('announcements').select('*').order('created_at', { ascending: false });
    if (limit) query = query.limit(limit);
    const { data, error } = await query;
    return { data: data || [], error };
  }

  let rows = [..._loadAnnouncements()].reverse(); // newest first
  if (limit) rows = rows.slice(0, limit);
  return { data: rows, error: null };
}

/**
 * Create a public announcement (admin use).
 * @param {{ title: string, body: string }} payload
 */
async function createAnnouncement({ title, body } = {}) {
  const normalized = {
    title: String(title || '').trim(),
    body: String(body || '').trim(),
  };
  if (!normalized.title || !normalized.body) {
    return { data: null, error: { message: 'Title and message are required.' } };
  }

  const sb = getSupabaseClient();

  if (sb) {
    const { data, error } = await sb.from('announcements').insert(normalized).select().single();
    if (error) return { data: null, error };
    await logAdminAction('Created announcement', { title: normalized.title });
    return { data, error: null };
  }

  const row = {
    id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()),
    ...normalized,
    created_at: new Date().toISOString(),
  };
  const rows = _loadAnnouncements();
  rows.push(row);
  _saveAnnouncements(rows);
  await logAdminAction('Created announcement', { title: normalized.title });
  return { data: row, error: null };
}

/**
 * Delete an announcement (admin use).
 * @param {string} id
 */
async function deleteAnnouncement(id) {
  const sb = getSupabaseClient();

  if (sb) {
    const { data, error } = await sb.from('announcements').delete().eq('id', id).select().single();
    if (error) return { data: null, error };
    await logAdminAction('Deleted announcement', { announcementId: id });
    return { data, error: null };
  }

  const rows = _loadAnnouncements();
  const idx = rows.findIndex(row => row.id === id);
  if (idx === -1) return { data: null, error: { message: 'Announcement not found.' } };
  const [removed] = rows.splice(idx, 1);
  _saveAnnouncements(rows);
  await logAdminAction('Deleted announcement', { announcementId: id });
  return { data: removed, error: null };
}

function normalizeApplicationRecord(record) {
  if (!record || typeof record !== 'object') return record;
  const uploaded = Array.isArray(record.uploaded_files)
    ? record.uploaded_files
    : Array.isArray(record.files)
      ? record.files
      : [];
  const seminarRows = Array.isArray(record.seminars) ? record.seminars : [];
  const seminarDetails = record.seminar_details || record.seminar || seminarRows[0] || null;
  const inspectionRows = Array.isArray(record.inspections) ? record.inspections : [];
  const inspectionDetails = record.inspection_details || record.inspection || inspectionRows[0] || null;
  return {
    ...record,
    fee_amount: record.fee_amount === null || record.fee_amount === undefined
      ? null
      : (Number.isFinite(Number(record.fee_amount)) ? Number(record.fee_amount) : null),
    fee_category: record.fee_category ? String(record.fee_category) : null,
    uploaded_files: uploaded,
    files: uploaded,
    feedback: Array.isArray(record.feedback) ? record.feedback : [],
    seminars: seminarRows,
    seminar_details: seminarDetails,
    seminar: seminarDetails,
    inspections: inspectionRows,
    inspection_details: inspectionDetails,
    inspection: inspectionDetails,
  };
}

function normalizeReportComplaintRecord(record) {
  if (!record || typeof record !== 'object') return record;
  return {
    ...record,
    complaint_type: record.complaint_type || 'report',
    status: record.status || 'new',
    subject: record.subject || '',
    details: record.details || '',
    created_at: record.created_at || new Date().toISOString(),
  };
}

async function tryApi(path, options = {}) {
  const { treat404AsUnavailable = true, ...fetchOptions } = options;

  try {
    const response = await fetch(`${API_BASE}${path}`, fetchOptions);
    if ((treat404AsUnavailable && response.status === 404) || response.status === 405) {
      return { available: false, data: null, error: null };
    }

    const isJson = (response.headers.get('content-type') || '').includes('application/json');
    const payload = isJson ? await response.json() : {};
    if (!response.ok) {
      return {
        available: true,
        data: null,
        error: payload?.error || { message: `Request failed (${response.status})` },
      };
    }

    return { available: true, data: payload?.data ?? payload, error: null };
  } catch {
    return { available: false, data: null, error: null };
  }
}

function uploadViaSignedUrl(uploadUrl, file, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', uploadUrl, true);
    xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');

    xhr.upload.onprogress = event => {
      if (typeof onProgress !== 'function' || !event.lengthComputable) return;
      const pct = Math.round((event.loaded / event.total) * 100);
      onProgress(pct);
    };

    xhr.onerror = () => reject({ message: 'Network error while uploading file.' });
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        if (typeof onProgress === 'function') onProgress(100);
        resolve(true);
        return;
      }
      reject({ message: `Upload failed (${xhr.status}).` });
    };

    xhr.send(file);
  });
}

function compressImageForUpload(file) {
  const isImage = (file?.type || '').startsWith('image/');
  const supported = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];
  if (!isImage || !supported.includes(file.type) || file.size <= IMAGE_COMPRESSION_THRESHOLD_BYTES) {
    return Promise.resolve(file);
  }

  return new Promise(resolve => {
    const img = new Image();
    const url = URL.createObjectURL(file);

    img.onload = () => {
      const ratio = Math.min(1, IMAGE_MAX_DIMENSION / Math.max(img.width, img.height));
      const width = Math.max(1, Math.round(img.width * ratio));
      const height = Math.max(1, Math.round(img.height * ratio));

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        URL.revokeObjectURL(url);
        resolve(file);
        return;
      }

      ctx.drawImage(img, 0, 0, width, height);
      const outputType = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
      const quality = outputType === 'image/jpeg' ? IMAGE_JPEG_QUALITY : undefined;

      canvas.toBlob(blob => {
        URL.revokeObjectURL(url);
        if (!blob || blob.size >= file.size * 0.95) {
          resolve(file);
          return;
        }
        resolve(new File([blob], file.name, { type: outputType, lastModified: Date.now() }));
      }, outputType, quality);
    };

    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(file);
    };

    img.src = url;
  });
}

function sanitizeFileNameSegment(value, fallback = 'document') {
  const cleaned = String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || fallback;
}

function getFileExtension(file) {
  const rawName = file?.name || '';
  const idx = rawName.lastIndexOf('.');
  const fromName = idx > -1 ? rawName.slice(idx + 1).toLowerCase() : '';
  if (fromName) return fromName;

  const byMimeType = {
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'application/pdf': 'pdf',
    'application/msword': 'doc',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  };

  return byMimeType[file?.type || ''] || 'bin';
}

function buildStoredFileName(applicationId, file, options = {}) {
  const applicationTag = sanitizeFileNameSegment(options.referenceNumber || applicationId, 'application');
  const documentTag = sanitizeFileNameSegment(options.fieldName, 'document');
  const extension = getFileExtension(file);
  return `${applicationTag}-${documentTag}-${Date.now()}.${extension}`;
}

// ─── Applications ─────────────────────────────────────────────────────────────

/**
 * Submit a new application.
 *
 * @param {{
 *   applicant_name: string,
 *   contact_info:   string,
 *   application_type: string,
 *   details: Record<string, string>,
 *   fee_amount?: number|null,
 *   fee_category?: string|null,
 * }} payload
 * @returns {Promise<{data: object|null, error: object|null}>}
 */
async function submitApplication(payload) {
  // Log public submission after successful insert
  // (log after handling Supabase or demo path)

  const apiResult = await tryApi('/applications', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  if (apiResult.available) {
    if (apiResult.error || !apiResult.data) {
      return { data: null, error: apiResult.error || { message: 'Application submission failed.' } };
    }

    const data = normalizeApplicationRecord(apiResult.data);
    const referenceNumber = data?.reference_number || '';
    const contactInfo = payload.contact_info || payload.email_address || '';
    if (referenceNumber && contactInfo) saveApplicantContact(referenceNumber, contactInfo);

    // The "Submitted application" audit event is written server-side by
    // /api/applications/verify-email when the staging row is promoted, so
    // only real (email-verified) applications notify admins.

    return { 
      data: {
        ...data,
        email_provided: !!payload.email_address,
        requires_email_verification: !!payload.email_address,
      }, 
      error: null 
    };
  }

  if (getSupabaseClient()) {
    return {
      data: null,
      error: { message: 'Secure application service is unavailable. Please try again later.' },
    };
  }

  // ── Demo / offline path ──
  const reference_number = generateReferenceNumber();
  const email = payload.email_address || null;

  // Demo OTP: no backend to email from, so print the code to the browser console
  let demoOtp = null;
  if (email) {
    demoOtp = generateOtp();
    console.log(`[DEMO] Email verification code for ${email} (ref: ${reference_number}): ${demoOtp}`);
  }

  const row = {
    id:               crypto.randomUUID ? crypto.randomUUID() : String(Date.now()),
    reference_number,
    applicant_name:   payload.applicant_name,
    contact_info:     payload.contact_info,
    application_type: payload.application_type,
    fee_amount: Number.isFinite(Number(payload.fee_amount)) ? Number(payload.fee_amount) : null,
    fee_category: payload.fee_category ? String(payload.fee_category) : null,
    status:           'pending',
    created_at:       new Date().toISOString(),
    details:          payload.details || {},
    files:            [],
    feedback:         [],
    email:            email,
    otp:              demoOtp,
    otp_expires_at:   demoOtp ? getOtpExpiryTimestamp() : null,
    email_verified:   false,
  };

  const rows = _loadStore();
  rows.push(row);
  _saveStore(rows);

  const normalized = normalizeApplicationRecord(row);
  await logPublicAction('Submitted application', payload.applicant_name, reference_number, { application_type: payload.application_type });
  
  return { 
    data: {
      ...normalized,
      email_provided: !!email,
      requires_email_verification: !!email,
      otp_sent: false,
    }, 
    error: null 
  };
}

/**
 * Fetch all applications (admin use).
 * @returns {Promise<{data: object[]|null, error: object|null}>}
 */
async function fetchApplications({ status, search, page = 1, perPage = 15 } = {}) {
  const sb = getSupabaseClient();

  if (sb) {
    let query = sb
      .from('applications')
      .select('id, reference_number, applicant_name, contact_info, application_type, fee_amount, fee_category, status, created_at, updated_at')
      .order('created_at', { ascending: false })
      .range((page - 1) * perPage, page * perPage - 1);

    if (status && status !== 'all') query = query.eq('status', status);
    if (search) query = query.or(
      `applicant_name.ilike.%${search}%,reference_number.ilike.%${search}%,application_type.ilike.%${search}%`
    );

    const { data, error } = await query;
    return { data, error };
  }

  // Demo path
  let rows = _loadStore();
  if (status && status !== 'all') rows = rows.filter(r => r.status === status);
  if (search) {
    const q = search.toLowerCase();
    rows = rows.filter(r =>
      r.applicant_name.toLowerCase().includes(q) ||
      r.reference_number.toLowerCase().includes(q) ||
      r.application_type.toLowerCase().includes(q)
    );
  }
  rows = [...rows].reverse(); // newest first
  return { data: rows, error: null };
}

/**
 * Get a single application by its reference number (public status tracking).
 * @param {string} referenceNumber
 * @param {string} [applicantContact=''] - Contact number or email for verification
 */
async function fetchByReferenceNumber(referenceNumber, applicantContact = '') {
  const reference = normalizeReferenceNumber(referenceNumber);
  if (applicantContact) saveApplicantContact(reference, applicantContact);

  const headers = await buildApiHeaders(reference, applicantContact);
  const apiResult = await tryApi(`/status?reference=${encodeURIComponent(reference)}`, {
    headers,
    treat404AsUnavailable: false,
  });

  if (apiResult.available) {
    if (apiResult.error || !apiResult.data) {
      return { data: null, error: apiResult.error || { message: 'Application not found.' } };
    }
    return { data: normalizeApplicationRecord(apiResult.data), error: null };
  }

  if (getSupabaseClient()) {
    return {
      data: null,
      error: { message: 'Secure status service is unavailable. Please try again later.' },
    };
  }

  // Demo path: require contact/email verification
  const rows = _loadStore();
  const row = rows.find(r => normalizeReferenceNumber(r.reference_number) === reference);
  if (!row) return { data: null, error: { message: 'Application not found.' } };

  // Contact/email is now required
  if (!applicantContact) {
    return { data: null, error: { message: 'Contact number or email is required to view this application.' } };
  }

  const normalizedProvided = String(applicantContact).trim().toLowerCase();
  const storedContact = String(row.contact_info || '').trim().toLowerCase();
  const storedEmail = String(row.email || '').trim().toLowerCase();
  if (normalizedProvided !== storedContact && normalizedProvided !== storedEmail) {
    return { data: null, error: { message: 'Application not found.' } };
  }

  return { data: normalizeApplicationRecord(row), error: null };
}

/**
 * Get a single application by ID (admin use).
 * @param {string} id
 */
async function fetchApplicationById(id) {
  const sb = getSupabaseClient();

  if (sb) {
    const { data, error } = await sb
      .from('applications')
      .select('id, reference_number, applicant_name, contact_info, application_type, fee_amount, fee_category, status, permit_duration, permit_expires_at, permit_format, permit_document_id, created_at, updated_at, application_details(*), uploaded_files!uploaded_files_application_id_fkey(*), feedback(*), seminars(*), inspections(*)')
      .eq('id', id)
      .single();
    return { data: normalizeApplicationRecord(data), error };
  }

  // Demo path
  const rows = _loadStore();
  const row  = rows.find(r => r.id === id);
  if (!row) return { data: null, error: { message: 'Not found.' } };
  return { data: normalizeApplicationRecord(row), error: null };
}

/**
 * Fetch seminar schedule records for an application.
 * @param {string} applicationId
 */
async function fetchApplicationSeminars(applicationId) {
  const sb = getSupabaseClient();

  if (sb) {
    const { data, error } = await sb
      .from('seminars')
      .select('*')
      .eq('application_id', applicationId)
      .order('scheduled_at', { ascending: true });
    return { data: data || [], error };
  }

  const rows = _loadSeminars().filter(row => row.application_id === applicationId);
  return { data: rows, error: null };
}

/**
 * Schedule a seminar for an applicant and add the applicant as an attendee.
 * @param {string} applicationId
 * @param {{ seminar_type: string, scheduled_at: string, location?: string, notes?: string }} payload
 */
async function scheduleSeminar(applicationId, payload = {}) {
  const { seminar_type, scheduled_at, location = '', notes = '' } = payload;
  const appRec = await fetchApplicationById(applicationId);
  const applicantName = appRec?.data?.applicant_name || 'Applicant';
  const referenceNumber = appRec?.data?.reference_number || null;

  if (!seminar_type || !scheduled_at) {
    return { data: null, error: { message: 'Seminar type and date are required.' } };
  }

  const seminarEvent = {
    type: 'seminar',
    title: 'Seminar schedule',
    lines: [
      `Seminar: ${seminar_type}`,
      `Date and time: ${new Date(scheduled_at).toLocaleString()}`,
      location ? `Location: ${location}` : null,
      notes ? `Notes: ${notes}` : null,
    ].filter(Boolean),
  };
  const sb = getSupabaseClient();

  if (sb) {
    const { data: seminar, error: seminarErr } = await sb
      .from('seminars')
      .insert({
        application_id: applicationId,
        seminar_type,
        scheduled_at,
        location,
        notes,
      })
      .select()
      .single();

    if (seminarErr) return { data: null, error: seminarErr };

    const { error: attendeeErr } = await sb
      .from('seminar_attendees')
      .insert({
        seminar_id: seminar.id,
        application_id: applicationId,
        applicant_name: applicantName,
        reference_number: referenceNumber,
        status: 'scheduled',
      });

    if (attendeeErr) {
      console.warn('Could not add seminar attendee record:', attendeeErr.message);
    }

    await sb.from('applications').update({ status: 'seminar_scheduled' }).eq('id', applicationId);
    await logAdminAction('Scheduled seminar', {
      applicationId,
      reference_number: referenceNumber,
      seminar_type,
      scheduled_at,
      location,
      notes,
    });
    notifyApplicant(seminarEvent, { referenceNumber: referenceNumber || '', applicationId });
    return { data: seminar, error: null };
  }

  const seminarRecord = {
    id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()),
    application_id: applicationId,
    seminar_type,
    scheduled_at,
    location,
    notes,
    created_at: new Date().toISOString(),
  };

  const seminars = _loadSeminars();
  seminars.push(seminarRecord);
  _saveSeminars(seminars);

  const attendees = _loadSeminarAttendees();
  attendees.push({
    id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()),
    seminar_id: seminarRecord.id,
    application_id: applicationId,
    applicant_name: applicantName,
    reference_number: referenceNumber,
    status: 'scheduled',
    created_at: new Date().toISOString(),
  });
  _saveSeminarAttendees(attendees);

  const rows = _loadStore();
  const appRow = rows.find(r => r.id === applicationId);
  if (appRow) {
    appRow.status = 'seminar_scheduled';
    appRow.seminar_details = { ...seminarRecord };
    _saveStore(rows);
  }

  await logAdminAction('Scheduled seminar', {
    applicationId,
    reference_number: referenceNumber,
    seminar_type,
    scheduled_at,
    location,
    notes,
  });
  notifyApplicant(seminarEvent, { referenceNumber: referenceNumber || '', applicationId });
  return { data: seminarRecord, error: null };
}

async function createSeminar(payload = {}) {
  const { application_id = null, seminar_type, scheduled_at, location = '', notes = '', title = '' } = payload;

  if (!seminar_type || !scheduled_at) {
    return { data: null, error: { message: 'Seminar type and date are required.' } };
  }

  const sb = getSupabaseClient();

  if (sb) {
    const { data: seminar, error: seminarErr } = await sb
      .from('seminars')
      .insert({
        application_id,
        seminar_type,
        scheduled_at,
        location,
        notes,
      })
      .select()
      .single();

    if (seminarErr) return { data: null, error: seminarErr };

    if (application_id) {
      await sb.from('applications').update({ status: 'seminar_scheduled' }).eq('id', application_id);
    }

    await logAdminAction('Created seminar', {
      seminar_type,
      scheduled_at,
      location,
      notes,
      title,
      application_id,
    });

    if (application_id) {
      notifyApplicant({
        type: 'seminar',
        title: 'Seminar schedule',
        lines: [
          title ? `Seminar: ${title}` : `Seminar: ${seminar_type}`,
          `Date and time: ${new Date(scheduled_at).toLocaleString()}`,
          location ? `Location: ${location}` : null,
          notes ? `Notes: ${notes}` : null,
        ].filter(Boolean),
      }, { applicationId: application_id });
    }

    return { data: seminar, error: null };
  }

  const seminarRecord = {
    id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()),
    application_id,
    seminar_type,
    scheduled_at,
    location,
    notes,
    status: 'scheduled',
    created_at: new Date().toISOString(),
  };

  const seminars = _loadSeminars();
  seminars.push(seminarRecord);
  _saveSeminars(seminars);

  if (application_id) {
    const rows = _loadStore();
    const appRow = rows.find(r => r.id === application_id);
    if (appRow) {
      appRow.status = 'seminar_scheduled';
      appRow.seminar_details = { ...seminarRecord };
      _saveStore(rows);
    }
  }

  await logAdminAction('Created seminar', {
    seminar_type,
    scheduled_at,
    location,
    notes,
    title,
    application_id,
  });

  if (application_id) {
    notifyApplicant({
      type: 'seminar',
      title: 'Seminar schedule',
      lines: [
        title ? `Seminar: ${title}` : `Seminar: ${seminar_type}`,
        `Date and time: ${new Date(scheduled_at).toLocaleString()}`,
        location ? `Location: ${location}` : null,
        notes ? `Notes: ${notes}` : null,
      ].filter(Boolean),
    }, { applicationId: application_id });
  }

  return { data: seminarRecord, error: null };
}

async function fetchSeminars({ search = '', page = 1, perPage = 15 } = {}) {
  const sb = getSupabaseClient();

  if (sb) {
    let query = sb
      .from('seminars')
      .select('*')
      .order('scheduled_at', { ascending: false })
      .range((page - 1) * perPage, page * perPage - 1);

    if (search) query = query.or(`seminar_type.ilike.%${search}%,location.ilike.%${search}%`);

    const { data, error } = await query;
    return { data: data || [], error };
  }

  let rows = _loadSeminars();
  if (search) {
    const q = search.toLowerCase();
    rows = rows.filter(row =>
      (row.seminar_type || '').toLowerCase().includes(q) ||
      (row.location || '').toLowerCase().includes(q)
    );
  }

  const start = (page - 1) * perPage;
  return { data: rows.slice(start, start + perPage), error: null };
}

async function fetchSeminarById(id) {
  const sb = getSupabaseClient();

  if (sb) {
    const { data, error } = await sb.from('seminars').select('*').eq('id', id).single();
    return { data, error };
  }

  const rows = _loadSeminars();
  const row = rows.find(item => item.id === id);
  return { data: row || null, error: row ? null : { message: 'Seminar not found.' } };
}

async function fetchSeminarAttendees(seminarId) {
  const sb = getSupabaseClient();

  if (sb) {
    const { data, error } = await sb
      .from('seminar_attendees')
      .select('*')
      .eq('seminar_id', seminarId)
      .order('created_at', { ascending: true });

    return { data: data || [], error };
  }

  const rows = _loadSeminarAttendees().filter(row => row.seminar_id === seminarId);
  return { data: rows, error: null };
}

async function addSeminarAttendee(seminarId, applicationId, attendee = {}) {
  const { applicant_name, reference_number } = attendee;
  if (!seminarId || !applicationId) {
    return { data: null, error: { message: 'Seminar and applicant are required.' } };
  }

  const sb = getSupabaseClient();

  if (sb) {
    const payload = {
      seminar_id: seminarId,
      application_id: applicationId,
      applicant_name: applicant_name || 'Applicant',
      reference_number: reference_number || null,
      status: 'pending',
    };

    const { data, error } = await sb.from('seminar_attendees').insert(payload).select().single();
    if (error) return { data: null, error };

    const { error: statusErr } = await sb
      .from('applications')
      .update({ status: 'seminar_scheduled' })
      .eq('id', applicationId);

    if (statusErr) return { data: null, error: statusErr };

    await logAdminAction('Added seminar attendee', { seminarId, applicationId, reference_number, applicant_name: payload.applicant_name });
    return { data, error: null };
  }

  const attendees = _loadSeminarAttendees();
  const row = {
    id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()),
    seminar_id: seminarId,
    application_id: applicationId,
    applicant_name: applicant_name || 'Applicant',
    reference_number: reference_number || null,
    status: 'pending',
    attendance_status: 'pending',
    created_at: new Date().toISOString(),
  };

  attendees.push(row);
  _saveSeminarAttendees(attendees);

  const rows = _loadStore();
  const appRow = rows.find(r => r.id === applicationId);
  if (appRow) {
    appRow.status = 'seminar_scheduled';
    _saveStore(rows);
  }

  await logAdminAction('Added seminar attendee', { seminarId, applicationId, reference_number, applicant_name: row.applicant_name });
  return { data: row, error: null };
}

async function updateSeminarAttendeeStatus(attendeeId, attendanceStatus) {
  const normalized = attendanceStatus || 'pending';
  const sb = getSupabaseClient();

  if (sb) {
    const { data, error } = await sb
      .from('seminar_attendees')
      .update({ status: normalized })
      .eq('id', attendeeId)
      .select()
      .single();

    if (error) return { data: null, error };
    return { data, error: null };
  }

  const attendees = _loadSeminarAttendees();
  const idx = attendees.findIndex(row => row.id === attendeeId);
  if (idx === -1) return { data: null, error: { message: 'Attendee not found.' } };

  attendees[idx].status = normalized;
  attendees[idx].attendance_status = normalized;
  _saveSeminarAttendees(attendees);

  return { data: attendees[idx], error: null };
}

// ─── Inspections ─────────────────────────────────────────────────────────────

const INSPECTION_SELECT = '*, applications(reference_number, applicant_name, application_type)';

function _demoApplicationFor(applicationId) {
  const rows = _loadStore();
  return rows.find(r => r.id === applicationId) || null;
}

function _demoInspectionWithApp(row) {
  if (!row) return null;
  const app = _demoApplicationFor(row.application_id);
  return {
    ...row,
    applications: app
      ? { reference_number: app.reference_number, applicant_name: app.applicant_name, application_type: app.application_type }
      : null,
  };
}

function _seedDemoStaff() {
  const staff = _loadStaff();
  if (staff.length > 0) return staff;
  const seeded = [
    { user_id: 'demo-admin', email: 'admin@demo.local', role: 'admin', active: true, created_at: new Date().toISOString() },
    { user_id: 'demo-inspector', email: 'inspector@demo.local', role: 'inspector', active: true, created_at: new Date().toISOString() },
  ];
  _saveStaff(seeded);
  return seeded;
}

/**
 * Schedule an inspection for an application (admin use).
 * @param {string} applicationId
 * @param {{ inspector_id: string, scheduled_at: string, location?: string, notes?: string }} payload
 */
async function scheduleInspection(applicationId, payload = {}) {
  const { inspector_id, scheduled_at, location = '', notes = '' } = payload;
  if (!inspector_id || !scheduled_at) {
    return { data: null, error: { message: 'Inspector and date are required.' } };
  }

  const inspectionEvent = {
    type: 'inspection',
    title: 'Inspection schedule',
    lines: [
      `Date and time: ${new Date(scheduled_at).toLocaleString()}`,
      location ? `Location: ${location}` : null,
      notes ? `Notes: ${notes}` : null,
    ].filter(Boolean),
  };
  const sb = getSupabaseClient();

  if (sb) {
    const { data, error } = await sb
      .from('inspections')
      .insert({ application_id: applicationId, inspector_id, scheduled_at, location, notes })
      .select()
      .single();

    if (error) return { data: null, error };

    await sb.from('applications').update({ status: INSPECTION_SCHEDULED_STATUS }).eq('id', applicationId);
    const appRec = await fetchApplicationById(applicationId);
    await logAdminAction('Scheduled inspection', {
      applicationId,
      reference_number: appRec?.data?.reference_number || null,
      inspector_id,
      scheduled_at,
      location,
      notes,
    });
    notifyApplicant(inspectionEvent, { referenceNumber: appRec?.data?.reference_number || '', applicationId });
    return { data, error: null };
  }

  const record = {
    id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()),
    application_id: applicationId,
    inspector_id,
    scheduled_at,
    location,
    notes,
    status: 'scheduled',
    result: null,
    findings: '',
    completed_at: null,
    created_at: new Date().toISOString(),
  };

  const inspections = _loadInspections();
  inspections.push(record);
  _saveInspections(inspections);

  const rows = _loadStore();
  const appRow = rows.find(r => r.id === applicationId);
  if (appRow) {
    appRow.status = INSPECTION_SCHEDULED_STATUS;
    appRow.inspection_details = { ...record };
    _saveStore(rows);
  }

  await logAdminAction('Scheduled inspection', {
    applicationId,
    inspector_id,
    scheduled_at,
    location,
    notes,
  });
  notifyApplicant(inspectionEvent, { applicationId });
  return { data: record, error: null };
}

/**
 * List inspections with their application summary (admin use).
 * @param {{ search?: string, status?: string, page?: number, perPage?: number }} options
 */
async function fetchInspections({ search = '', status = '', page = 1, perPage = 15 } = {}) {
  const sb = getSupabaseClient();

  if (sb) {
    let query = sb
      .from('inspections')
      .select(INSPECTION_SELECT)
      .order('scheduled_at', { ascending: false })
      .range((page - 1) * perPage, page * perPage - 1);

    if (status) query = query.eq('status', status);
    if (search) query = query.or(`applications.reference_number.ilike.%${search}%,location.ilike.%${search}%`);

    const { data, error } = await query;
    return { data: data || [], error };
  }

  let rows = _loadInspections().map(_demoInspectionWithApp);
  if (status) rows = rows.filter(row => row.status === status);
  if (search) {
    const q = search.toLowerCase();
    rows = rows.filter(row =>
      (row.applications?.reference_number || '').toLowerCase().includes(q) ||
      (row.location || '').toLowerCase().includes(q)
    );
  }

  const start = (page - 1) * perPage;
  return { data: rows.slice(start, start + perPage), error: null };
}

/**
 * Fetch one inspection with its application summary.
 * @param {string} id
 */
async function fetchInspectionById(id) {
  const sb = getSupabaseClient();

  if (sb) {
    const { data, error } = await sb.from('inspections').select(INSPECTION_SELECT).eq('id', id).single();
    return { data, error };
  }

  const row = _loadInspections().find(item => item.id === id);
  return { data: _demoInspectionWithApp(row), error: row ? null : { message: 'Inspection not found.' } };
}

/**
 * Fetch inspections assigned to one inspector, upcoming first (inspector app).
 * @param {string} inspectorId
 */
async function fetchMyInspections(inspectorId) {
  const sb = getSupabaseClient();

  if (sb) {
    const { data, error } = await sb
      .from('inspections')
      .select(INSPECTION_SELECT)
      .eq('inspector_id', inspectorId)
      .order('scheduled_at', { ascending: true });
    return { data: data || [], error };
  }

  const rows = _loadInspections()
    .filter(row => row.inspector_id === inspectorId)
    .sort((a, b) => String(a.scheduled_at).localeCompare(String(b.scheduled_at)))
    .map(_demoInspectionWithApp);
  return { data: rows, error: null };
}

/**
 * Update an inspection (reschedule, reassign, start, cancel — admin use).
 * @param {string} id
 * @param {{ inspector_id?: string, scheduled_at?: string, location?: string, notes?: string, status?: string }} updates
 */
async function updateInspection(id, updates = {}) {
  const allowed = ['inspector_id', 'scheduled_at', 'location', 'notes', 'status'];
  const payload = {};
  for (const key of allowed) {
    if (updates[key] !== undefined && updates[key] !== null) payload[key] = updates[key];
  }
  if (Object.keys(payload).length === 0) {
    return { data: null, error: { message: 'Nothing to update.' } };
  }

  const sb = getSupabaseClient();

  if (sb) {
    const { data, error } = await sb.from('inspections').update(payload).eq('id', id).select().single();
    if (error) return { data: null, error };

    if (payload.status) {
      await logAdminAction('Updated inspection', { inspectionId: id, ...payload });
    }
    if (payload.scheduled_at || payload.location || payload.notes) {
      notifyApplicant({
        type: 'inspection',
        title: 'Inspection schedule update',
        lines: [
          payload.scheduled_at ? `New date and time: ${new Date(payload.scheduled_at).toLocaleString()}` : null,
          payload.location ? `New location: ${payload.location}` : null,
          payload.notes ? `Notes: ${payload.notes}` : null,
        ].filter(Boolean),
      }, { applicationId: data.application_id });
    }
    return { data, error: null };
  }

  const inspections = _loadInspections();
  const idx = inspections.findIndex(row => row.id === id);
  if (idx === -1) return { data: null, error: { message: 'Inspection not found.' } };

  inspections[idx] = { ...inspections[idx], ...payload };
  _saveInspections(inspections);

  const rows = _loadStore();
  const appRow = rows.find(r => r.id === inspections[idx].application_id);
  if (appRow) {
    appRow.inspection_details = { ...inspections[idx] };
    _saveStore(rows);
  }

  if (payload.status) {
    await logAdminAction('Updated inspection', { inspectionId: id, ...payload });
  }
  if (payload.scheduled_at || payload.location || payload.notes) {
    notifyApplicant({
      type: 'inspection',
      title: 'Inspection schedule update',
      lines: [
        payload.scheduled_at ? `New date and time: ${new Date(payload.scheduled_at).toLocaleString()}` : null,
        payload.location ? `New location: ${payload.location}` : null,
        payload.notes ? `Notes: ${payload.notes}` : null,
      ].filter(Boolean),
    }, { applicationId: inspections[idx].application_id });
  }
  return { data: inspections[idx], error: null };
}

/**
 * Complete an inspection with its result and findings (inspector app / sync queue).
 * Conditional update: only a scheduled or in-progress inspection can be completed,
 * so a cancelled/reassigned inspection surfaces as a conflict instead of being
 * silently overwritten.
 * @param {{ id: string, application_id: string }} inspection
 * @param {{ result: 'pass'|'fail', findings?: string }} payload
 * @returns {Promise<{ data: object|null, error: object|null, conflict: boolean }>}
 */
async function completeInspection(inspection, payload = {}) {
  const { result, findings = '' } = payload;
  if (!inspection?.id || !inspection?.application_id || !inspection?.inspector_id) {
    return { data: null, error: { message: 'Inspection and application are required.' }, conflict: false };
  }
  if (result !== 'pass' && result !== 'fail') {
    return { data: null, error: { message: 'A pass or fail result is required.' }, conflict: false };
  }

  const resultEvent = {
    type: 'inspection_completed',
    title: 'Inspection completed',
    lines: [
      `Result: ${result === 'pass' ? 'PASSED' : 'FAILED'}`,
      findings ? `Findings: ${findings}` : null,
    ].filter(Boolean),
  };
  const sb = getSupabaseClient();

  if (sb) {
    const { data, error } = await sb
      .from('inspections')
      .update({ status: 'completed', result, findings, completed_at: new Date().toISOString() })
      .eq('id', inspection.id)
      .eq('inspector_id', inspection.inspector_id)
      .in('status', ['scheduled', 'in_progress'])
      .select()
      .maybeSingle();

    if (error) return { data: null, error, conflict: false };
    if (!data) return { data: null, error: null, conflict: true };

    await sb.from('applications').update({ status: INSPECTION_COMPLETED_STATUS }).eq('id', inspection.application_id);
    const appRec = await fetchApplicationById(inspection.application_id);
    await logAdminAction('Completed inspection', {
      applicationId: inspection.application_id,
      reference_number: appRec?.data?.reference_number || null,
      inspectionId: inspection.id,
      result,
    });
    notifyApplicant(resultEvent, { referenceNumber: appRec?.data?.reference_number || '', applicationId: inspection.application_id });
    return { data, error: null, conflict: false };
  }

  const inspections = _loadInspections();
  const idx = inspections.findIndex(row => row.id === inspection.id);
  if (idx === -1) return { data: null, error: { message: 'Inspection not found.' }, conflict: false };
  if (!['scheduled', 'in_progress'].includes(inspections[idx].status)) {
    return { data: null, error: null, conflict: true };
  }
  if (inspections[idx].inspector_id !== inspection.inspector_id) {
    return { data: null, error: null, conflict: true };
  }

  inspections[idx] = {
    ...inspections[idx],
    status: 'completed',
    result,
    findings,
    completed_at: new Date().toISOString(),
  };
  _saveInspections(inspections);

  const rows = _loadStore();
  const appRow = rows.find(r => r.id === inspection.application_id);
  if (appRow) {
    appRow.status = INSPECTION_COMPLETED_STATUS;
    appRow.inspection_details = { ...inspections[idx] };
    _saveStore(rows);
  }

  await logAdminAction('Completed inspection', {
    applicationId: inspection.application_id,
    inspectionId: inspection.id,
    reference_number: appRow?.reference_number || null,
    result,
  });
  notifyApplicant(resultEvent, { applicationId: inspection.application_id });
  return { data: inspections[idx], error: null, conflict: false };
}

/**
 * List active staff, optionally by role (admin console).
 * @param {{ role?: string }} options
 */
async function fetchStaffMembers({ role = '' } = {}) {
  const sb = getSupabaseClient();

  if (sb) {
    let query = sb
      .from('staff_members')
      .select('user_id, email, role, active')
      .eq('active', true)
      .order('email', { ascending: true });

    if (role) query = query.eq('role', role);

    const { data, error } = await query;
    return { data: data || [], error };
  }

  let rows = _seedDemoStaff();
  if (role) rows = rows.filter(row => row.role === role);
  return { data: rows, error: null };
}

/**
 * Create a staff account (admin use). Online mode goes through the
 * service-role API endpoint; demo mode appends to the localStorage store.
 * @param {{ email: string, password: string, role?: string }} payload
 */
async function createStaffAccount({ email, password, role = 'admin' } = {}) {
  const sb = getSupabaseClient();

  if (sb) {
    const { data } = await sb.auth.getSession();
    const token = data?.session?.access_token;
    if (!token) return { data: null, error: { message: 'Not signed in.' } };

    try {
      const response = await fetch(`${API_BASE}/staff`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`,
        },
        body: JSON.stringify({ email, password, role }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        return { data: null, error: { message: payload?.error?.message || 'Failed to create staff account.' } };
      }
      return { data: payload.staff || null, error: null };
    } catch {
      return { data: null, error: { message: 'Could not reach the staff API. It is only available on the deployed site.' } };
    }
  }

  const normalizedEmail = String(email || '').trim().toLowerCase();
  if (!normalizedEmail) {
    return { data: null, error: { message: 'Email is required.' } };
  }

  const rows = _seedDemoStaff();
  if (rows.some(row => String(row.email).toLowerCase() === normalizedEmail)) {
    return { data: null, error: { message: 'An account with that email already exists.' } };
  }

  const account = {
    user_id: crypto.randomUUID ? crypto.randomUUID() : `demo-${Date.now()}`,
    email: normalizedEmail,
    role,
    active: true,
    created_at: new Date().toISOString(),
  };
  rows.push(account);
  _saveStaff(rows);
  await logAdminAction('Created staff account', { email: normalizedEmail, role });
  return { data: account, error: null };
}

/**
 * Update the status of an application (admin use).
 * @param {string} id
 * @param {'pending'|'for_payment'|'seminar_scheduled'|'approved'|'rejected'|'needs_revision'} status
 * @param {{ permit_duration?: 'permanent'|'temporary'|null, permit_expires_at?: string|null, permit_format?: 'physical'|'e_permit'|null }} [extra]
 *   Extra columns to write alongside the status (permit decision fields).
 */
function approvalEventLines(extra) {
  const lines = [];
  if (extra.permit_duration === 'temporary' && extra.permit_expires_at) {
    const m = String(extra.permit_expires_at).match(/^(\d{4})-(\d{2})-(\d{2})/);
    const until = m
      ? new Date(+m[1], m[2] - 1, +m[3]).toLocaleDateString('en-PH', { year: 'numeric', month: 'long', day: 'numeric' })
      : String(extra.permit_expires_at);
    lines.push(`Your application has been approved with a temporary permit valid until ${until}.`);
  } else {
    lines.push(`Your application has been approved with a ${extra.permit_duration} permit.`);
  }
  if (extra.permit_format === 'e_permit') lines.push('Your e-permit (e-certificate) will be available online.');
  else if (extra.permit_format === 'physical') lines.push('Your physical permit will be ready for pickup at the office.');
  return lines;
}

async function updateApplicationStatus(id, status, extra = {}) {
  const currentStatus = await getApplicationStatus(id);
  if (currentStatus && isFinalDecision(currentStatus)) {
    return {
      data: null,
      error: { message: `A final decision (${currentStatus.replace(/_/g, ' ')}) has been recorded and can no longer be changed.` },
    };
  }

  const lines = status === 'approved' && extra.permit_duration
    ? approvalEventLines(extra)
    : [`Your application status is now: ${String(status).replace(/_/g, ' ')}.`];
  const statusEvent = {
    type: 'status',
    title: 'Application status update',
    lines,
  };
  const sb = getSupabaseClient();

  if (sb) {
    const { data, error } = await sb
      .from('applications')
      .update({ status, ...extra })
      .eq('id', id)
      .select()
      .single();
    if (!error) {
      const { data: appRec } = await fetchApplicationById(id);
      const refNum = appRec?.reference_number || null;
      await logAdminAction(`Updated application status to ${status}`, { reference_number: refNum, newStatus: status, ...extra });
      notifyApplicant(statusEvent, { referenceNumber: refNum || '', applicationId: id });
    }
    return { data, error };
  }

  const rows = _loadStore();
  const idx  = rows.findIndex(r => r.id === id);
  if (idx === -1) return { data: null, error: { message: 'Not found.' } };
  rows[idx].status = status;
  Object.assign(rows[idx], extra);
  _saveStore(rows);
  notifyApplicant(statusEvent, { applicationId: id });
  return { data: rows[idx], error: null };
}

/**
 * Attach the digital copy of the issued permit/certificate (admin use).
 * Never touches status, so it stays available after the final-decision lock.
 * @param {string} applicationId
 * @param {string} fileId - uploaded_files.id of the uploaded permit copy
 */
async function setPermitDocument(applicationId, fileId) {
  if (!applicationId || !fileId) {
    return { data: null, error: { message: 'Application and file are required.' } };
  }

  const sb = getSupabaseClient();

  if (sb) {
    const { data, error } = await sb
      .from('applications')
      .update({ permit_document_id: fileId })
      .eq('id', applicationId)
      .select('id, permit_document_id')
      .single();
    if (error) return { data: null, error };

    const appRec = await fetchApplicationById(applicationId);
    await logAdminAction('Attached permit document', {
      reference_number: appRec?.data?.reference_number || null,
      file_id: fileId,
    });
    notifyApplicant({
      type: 'permit',
      title: 'Permit available',
      lines: ['The digital copy of your permit/certificate is now available on the Track Application page.'],
    }, { referenceNumber: appRec?.data?.reference_number || '', applicationId });
    return { data, error: null };
  }

  const rows = _loadStore();
  const app = rows.find(r => r.id === applicationId);
  if (!app) return { data: null, error: { message: 'Not found.' } };
  const file = (app.files || []).find(f => f.id === fileId) || null;
  app.permit_document = file;
  _saveStore(rows);

  await logAdminAction('Attached permit document', { applicationId, file_id: fileId });
  notifyApplicant({
    type: 'permit',
    title: 'Permit available',
    lines: ['The digital copy of your permit/certificate is now available on the Track Application page.'],
  }, { applicationId });
  return { data: { id: applicationId, permit_document_id: fileId }, error: null };
}

/**
 * Add feedback to an application (admin use).
 * @param {string} applicationId
 * @param {string} message
 */
async function addFeedback(applicationId, message) {
  // Log admin feedback addition
  await logAdminAction('Added feedback', { applicationId, message });
  const feedbackEvent = {
    type: 'feedback',
    title: 'New message from the RHU office',
    lines: [message],
  };
  const sb = getSupabaseClient();

  if (sb) {
    const { data, error } = await sb
      .from('feedback')
      .insert({ application_id: applicationId, message })
      .select()
      .single();
    if (!error) notifyApplicant(feedbackEvent, { applicationId });
    return { data, error };
  }

  // Demo path
  const rows   = _loadStore();
  const app    = rows.find(r => r.id === applicationId);
  if (!app) return { data: null, error: { message: 'Not found.' } };
  const fbRow  = { id: String(Date.now()), application_id: applicationId, message, created_at: new Date().toISOString() };
  app.feedback = app.feedback || [];
  app.feedback.push(fbRow);
  _saveStore(rows);
  notifyApplicant(feedbackEvent, { referenceNumber: app.reference_number || '', applicationId });
  return { data: fbRow, error: null };
}

function extractStoragePathFromPublicUrl(publicUrl) {
  if (!publicUrl || typeof publicUrl !== 'string') return null;

  const marker = '/storage/v1/object/public/applications/';
  const idx = publicUrl.indexOf(marker);
  if (idx === -1) return null;

  const encodedPath = publicUrl.slice(idx + marker.length);
  try {
    return decodeURIComponent(encodedPath);
  } catch {
    return encodedPath;
  }
}

/**
 * Delete a single uploaded file from an application.
 *
 * @param {string} applicationId
 * @param {{id?:string, file_name?:string, file_url?:string, storage_path?:string}} fileRecord
 * @returns {Promise<{data: object|null, error: object|null}>}
 */
async function deleteApplicationFile(applicationId, fileRecord) {
  const sb = getSupabaseClient();

  if (sb) {
    const fileUrl = fileRecord?.file_url || null;
    const filePath = fileRecord?.storage_path || extractStoragePathFromPublicUrl(fileUrl);

    if (filePath) {
      const { error: storageErr } = await sb.storage.from('applications').remove([filePath]);
      if (storageErr) console.warn('Storage file remove warning:', storageErr.message);
    }

    const query = sb
      .from('uploaded_files')
      .delete()
      .eq('application_id', applicationId);

    if (fileRecord?.id) query.eq('id', fileRecord.id);
    else query.eq('file_name', fileRecord?.file_name || '');
    if (fileUrl) query.eq('file_url', fileUrl);

    const { data, error } = await query.select();
    if (error) return { data: null, error };

    const row = Array.isArray(data) ? data[0] || null : data || null;
    const appRec = await fetchApplicationById(applicationId);
    await logAdminAction('Deleted uploaded file', {
      reference_number: appRec?.data?.reference_number || null,
      file_name: fileRecord?.file_name || fileUrl,
    });
    return { data: row, error: null };
  }

  // Demo path
  const rows = _loadStore();
  const app = rows.find(r => r.id === applicationId);
  if (!app) return { data: null, error: { message: 'Application not found.' } };

  app.files = app.files || [];
  const idx = app.files.findIndex(f =>
    (fileRecord?.file_url && f.file_url === fileRecord.file_url) ||
    (fileRecord?.file_name && f.file_name === fileRecord.file_name)
  );

  if (idx === -1) return { data: null, error: { message: 'File not found.' } };

  const [removed] = app.files.splice(idx, 1);
  _saveStore(rows);
  await logAdminAction('Deleted uploaded file (demo)', { applicationId, fileName: removed.file_name });
  return { data: removed, error: null };
}


/**
 * Delete an entire application and related records.
 *
 * @param {string} applicationId
 * @returns {Promise<{data: object|null, error: object|null}>}
 */
async function deleteApplication(applicationId) {
  // Log admin application deletion after successful removal
  const sb = getSupabaseClient();
  // Retrieve reference number for logging
  let reference_number = null;
  if (sb) {
    const { data: appRec, error: appErr } = await sb.from('applications').select('reference_number').eq('id', applicationId).single();
    if (!appErr && appRec) reference_number = appRec.reference_number;
  } else {
    const rows = _loadStore();
    const app = rows.find(r => r.id === applicationId);
    if (app) reference_number = app.reference_number;
  }

  if (sb) {
    const { data: fileRows, error: fileFetchErr } = await sb
      .from('uploaded_files')
      .select('id, file_url, storage_path')
      .eq('application_id', applicationId);

    if (fileFetchErr) return { data: null, error: fileFetchErr };

    const storagePaths = (fileRows || [])
      .map(f => f.storage_path || extractStoragePathFromPublicUrl(f.file_url))
      .filter(Boolean);

    if (storagePaths.length > 0) {
      const { error: storageErr } = await sb.storage.from('applications').remove(storagePaths);
      if (storageErr) {
        console.warn('Storage cleanup warning:', storageErr.message);
      }
    }

    const deleteOps = [
      sb.from('uploaded_files').delete().eq('application_id', applicationId),
      sb.from('application_details').delete().eq('application_id', applicationId),
      sb.from('feedback').delete().eq('application_id', applicationId),
      sb.from('applications').delete().eq('id', applicationId).select().single(),
    ];

    const [upFilesRes, detailsRes, feedbackRes, appRes] = await Promise.all(deleteOps);

    const firstErr = upFilesRes.error || detailsRes.error || feedbackRes.error || appRes.error;
    if (firstErr) return { data: null, error: firstErr };

    await logAdminAction('Deleted application', { reference_number });
    return { data: appRes.data || { id: applicationId }, error: null };
  }

  // Demo path
  const rows = _loadStore();
  const idx = rows.findIndex(r => r.id === applicationId);
  if (idx === -1) return { data: null, error: { message: 'Application not found.' } };

  const [removed] = rows.splice(idx, 1);
  _saveStore(rows);
  return { data: removed, error: null };
}

// ─── File uploads ─────────────────────────────────────────────────────────────

/**
 * Upload a file for an application to Supabase Storage.
 * Falls back to a data-URL stub in demo mode.
 *
 * @param {string} applicationId
 * @param {File}   file
 * @param {function(number):void} [onProgress]
 * @param {{fieldName?: string, referenceNumber?: string}} [options]
 * @returns {Promise<{url: string|null, error: object|null}>}
 */
async function uploadFile(applicationId, file, onProgress, options = {}) {
  const processedFile = await compressImageForUpload(file);
  const storedFileName = buildStoredFileName(applicationId, processedFile, options);

  if (!ALLOWED_UPLOAD_MIME_TYPES.has(processedFile.type || '')) {
    return { url: null, error: { message: 'Unsupported file type.' } };
  }

  const applicantContact = getApplicantContact(options.referenceNumber || '');
  const apiHeaders = await buildApiHeaders(options.referenceNumber || '', applicantContact);
  const signBody = {
    applicationId,
    fileName: storedFileName,
    fileType: processedFile.type,
    fileSize: processedFile.size,
  };
  if (options.inspectionId) signBody.inspectionId = options.inspectionId;

  const signResult = await tryApi('/uploads/sign', {
    method: 'POST',
    headers: apiHeaders,
    treat404AsUnavailable: false,
    body: JSON.stringify(signBody),
  });

  if (signResult.available) {
    if (signResult.error || !signResult.data?.uploadUrl || !signResult.data?.path || !signResult.data?.sessionId) {
      return { url: null, error: signResult.error || { message: 'Unable to start secure upload.' } };
    }

    try {
      await uploadViaSignedUrl(signResult.data.uploadUrl, processedFile, onProgress);
      const completeBody = {
        sessionId: signResult.data.sessionId,
        applicationId,
        fileName: storedFileName,
        fileType: processedFile.type,
        fileSize: processedFile.size,
        filePath: signResult.data.path,
      };
      if (options.inspectionId) completeBody.inspectionId = options.inspectionId;

      const completeResult = await tryApi('/uploads/complete', {
        method: 'POST',
        headers: apiHeaders,
        treat404AsUnavailable: false,
        body: JSON.stringify(completeBody),
      });

      if (!completeResult.available) {
        return { url: null, error: { message: 'Secure upload completion service is unavailable.' } };
      }
      if (completeResult.error) return { url: null, error: completeResult.error };

      return { url: null, error: null, file: completeResult.data || null };
    } catch (err) {
      return { url: null, error: err || { message: 'Upload failed.' } };
    }
  }

  if (getSupabaseClient()) {
    return { url: null, error: { message: 'Secure upload service is unavailable. Please try again later.' } };
  }

  // Demo: simulate upload with a fake delay and data-URL
  return new Promise(resolve => {
    let progress = 0;
    const interval = setInterval(() => {
      progress = Math.min(progress + 20, 100);
      if (typeof onProgress === 'function') onProgress(progress);
      if (progress >= 100) {
        clearInterval(interval);
        const reader = new FileReader();
        reader.onload = () => {
          const rows = _loadStore();
          const app = rows.find(r => r.id === applicationId);
          const fileRecord = {
            id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()),
            file_name: storedFileName,
            file_url: reader.result,
            file_type: processedFile.type,
            category: 'receipt',
          };
          if (app) {
            app.files = app.files || [];
            app.files.push(fileRecord);
            _saveStore(rows);
          }
          resolve({ url: reader.result, error: null, file: fileRecord });
        };
        reader.onerror = () => resolve({ url: null, error: { message: 'FileReader error' } });
        reader.readAsDataURL(processedFile);
      }
    }, 200);
  });
}

/**
 * Get dashboard count statistics (admin).
 * @returns {Promise<{total:number, pending:number, for_payment:number, approved:number, rejected:number, needs_revision:number}>}
 */
async function fetchStats() {
  const sb = getSupabaseClient();

  if (sb) {
    const [total, pending, for_payment, seminar_scheduled, approved, rejected, needs_revision] = await Promise.all([
      sb.from('applications').select('id', { count: 'exact', head: true }),
      sb.from('applications').select('id', { count: 'exact', head: true }).eq('status', 'pending'),
      sb.from('applications').select('id', { count: 'exact', head: true }).eq('status', 'for_payment'),
      sb.from('applications').select('id', { count: 'exact', head: true }).eq('status', 'seminar_scheduled'),
      sb.from('applications').select('id', { count: 'exact', head: true }).eq('status', 'approved'),
      sb.from('applications').select('id', { count: 'exact', head: true }).eq('status', 'rejected'),
      sb.from('applications').select('id', { count: 'exact', head: true }).eq('status', 'needs_revision'),
    ]);
    return {
      total:            total.count     || 0,
      pending:          pending.count   || 0,
      for_payment:      for_payment.count || 0,
      seminar_scheduled: seminar_scheduled.count || 0,
      approved:         approved.count  || 0,
      rejected:         rejected.count  || 0,
      needs_revision:   needs_revision.count || 0,
    };
  }

  const rows = _loadStore();
  const complaints = _loadReportComplaints();
  const count = s => rows.filter(r => r.status === s).length;
  return {
    total:            rows.length,
    pending:          count('pending'),
    for_payment:      count('for_payment'),
    seminar_scheduled: count('seminar_scheduled'),
    approved:         count('approved'),
    rejected:         count('rejected'),
    needs_revision:   count('needs_revision'),
    report_complaints: complaints.length,
  };
}

/**
 * Verify email with OTP before application can be fully submitted.
 * @param {string} referenceNumber - Application reference number
 * @param {string} otpCode - 6-digit OTP code
 * @param {string} email - Email address to verify
 * @returns {Promise<{success: boolean, message: string}>}
 */
async function verifyApplicantEmail(referenceNumber, otpCode, email) {
  const apiResult = await tryApi('/applications/verify-email', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reference_number: referenceNumber, otp_code: otpCode, email }),
  });

  if (apiResult.available) {
    if (apiResult.error || !apiResult.data?.verified) {
      return { success: false, message: apiResult.error?.message || 'Email verification failed.' };
    }
    return {
      success: true,
      message: apiResult.data.message || 'Email verified successfully.',
      application: apiResult.data.application || null,
    };
  }

  // ── Demo / offline path ──
  const reference = normalizeReferenceNumber(referenceNumber);
  const rows = _loadStore();
  const row = rows.find(r => normalizeReferenceNumber(r.reference_number) === reference);
  if (!row) return { success: false, message: 'Application not found.' };
  if ((row.email || '').toLowerCase() !== String(email || '').toLowerCase()) {
    return { success: false, message: 'Email does not match application.' };
  }
  if (row.email_verified) return { success: true, message: 'Email already verified.' };
  if (!isOtpNotExpired(row.otp_expires_at)) {
    return { success: false, message: 'Code has expired. Please request a new one.' };
  }
  if (!otpMatches(String(otpCode || '').trim(), String(row.otp || ''))) {
    return { success: false, message: 'Invalid verification code.' };
  }

  row.email_verified = true;
  _saveStore(rows);
  return {
    success: true,
    message: 'Email verified successfully.',
    application: normalizeApplicationRecord(row),
  };
}

/**
 * Resend OTP for email verification.
 * @param {string} referenceNumber - Application reference number
 * @param {string} email - Email address
 * @returns {Promise<{sent: boolean, message: string}>}
 */
async function resendApplicantOtp(referenceNumber, email) {
  const apiResult = await tryApi('/applications/resend-otp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reference_number: referenceNumber, email }),
  });

  if (apiResult.available) {
    if (apiResult.error || !apiResult.data?.sent) {
      return { sent: false, message: apiResult.error?.message || 'Failed to resend code.' };
    }
    return { sent: true, message: apiResult.data.message || 'Code resent successfully.' };
  }

  // ── Demo / offline path ──
  const reference = normalizeReferenceNumber(referenceNumber);
  const rows = _loadStore();
  const row = rows.find(r => normalizeReferenceNumber(r.reference_number) === reference);
  if (!row) return { sent: false, message: 'Application not found.' };
  if ((row.email || '').toLowerCase() !== String(email || '').toLowerCase()) {
    return { sent: false, message: 'Email does not match application.' };
  }
  if (row.email_verified) return { sent: false, message: 'Email already verified.' };

  row.otp = generateOtp();
  row.otp_expires_at = getOtpExpiryTimestamp();
  _saveStore(rows);
  console.log(`[DEMO] New email verification code for ${email} (ref: ${row.reference_number}): ${row.otp}`);
  return { sent: true, message: 'Demo mode: new code printed to the browser console (F12).' };
}

export { fetchLogs, logAdminAction, logPublicAction,
  submitApplication,
  submitReportComplaint,
  fetchApplications,
  fetchReportComplaints,
  fetchAnnouncements,
  createAnnouncement,
  deleteAnnouncement,
  fetchByReferenceNumber,
  fetchApplicationById,
  fetchApplicationSeminars,
  fetchSeminars,
  fetchSeminarById,
  fetchSeminarAttendees,
  scheduleSeminar,
  createSeminar,
  addSeminarAttendee,
  updateSeminarAttendeeStatus,
  scheduleInspection,
  fetchInspections,
  fetchInspectionById,
  fetchMyInspections,
  updateInspection,
  completeInspection,
  fetchStaffMembers,
  createStaffAccount,
  updateApplicationStatus,
  addFeedback,
  setPermitDocument,
  isFinalDecision,
  deleteApplicationFile,
  deleteApplication,
  uploadFile,
  fetchStats,
  verifyApplicantEmail,
  resendApplicantOtp,
};
