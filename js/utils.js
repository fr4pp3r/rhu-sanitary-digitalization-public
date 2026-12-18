/**
 * utils.js
 * Shared helper utilities used across the application.
 */

/**
 * Generate a human-readable reference number.
 * Format: SP-YYYYMMDD-XXXXXX  (6-char alphanumeric suffix)
 * @returns {string}
 */
function generateReferenceNumber() {
  const now    = new Date();
  const yyyy   = now.getFullYear();
  const mm     = String(now.getMonth() + 1).padStart(2, '0');
  const dd     = String(now.getDate()).padStart(2, '0');
  const suffix = Math.random().toString(36).padEnd(8, '0').substring(2, 8).toUpperCase();
  return `SP-${yyyy}${mm}${dd}-${suffix}`;
}

/**
 * Format bytes to a human-readable string.
 * @param {number} bytes
 * @returns {string}
 */
function formatFileSize(bytes) {
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  return `${(bytes / Math.pow(1024, i)).toFixed(1)} ${units[i]}`;
}

/**
 * Return an emoji icon suitable for a file's MIME type / extension.
 * @param {string} filename
 * @returns {string}
 */
function fileIcon(filename) {
  const ext = filename.split('.').pop().toLowerCase();
  if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp'].includes(ext)) return '🖼️';
  if (['pdf'].includes(ext)) return '📄';
  if (['doc', 'docx'].includes(ext)) return '📝';
  if (['xls', 'xlsx'].includes(ext)) return '📊';
  return '📎';
}

/**
 * Show a brief toast notification at the bottom-right.
 * @param {string} message
 * @param {'success'|'danger'|'warning'|'info'} type
 * @param {number} duration  milliseconds
 */
function showToast(message, type = 'success', duration = 3500) {
  let container = document.getElementById('toast-container');
  if (!container) {
    container = document.createElement('div');
    container.id = 'toast-container';
    container.className = 'toast-container';
    document.body.appendChild(container);
  }

  const toast = document.createElement('div');
  const icons = { success: '✅', danger: '❌', warning: '⚠️', info: 'ℹ️' };
  toast.className = `toast toast-${type}`;
  toast.innerHTML = `<span>${icons[type] || 'ℹ️'}</span><span>${escapeHtml(message)}</span>`;
  container.appendChild(toast);

  setTimeout(() => {
    toast.style.transition = 'opacity .4s ease, transform .4s ease';
    toast.style.opacity    = '0';
    toast.style.transform  = 'translateX(120%)';
    setTimeout(() => toast.remove(), 400);
  }, duration);
}

/**
 * Simple HTML escaping to avoid XSS when inserting user-controlled strings.
 * @param {string} str
 * @returns {string}
 */
function escapeHtml(str) {
  if (str == null) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#x27;');
}

/**
 * Retrieve a URL query-string parameter value.
 * @param {string} name
 * @returns {string|null}
 */
function getQueryParam(name) {
  return new URLSearchParams(window.location.search).get(name);
}

/**
 * Persist a value to localStorage (JSON serialised).
 * @param {string} key
 * @param {*}      value
 */
function saveLocal(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* quota exceeded */ }
}

/**
 * Load and JSON-parse a value from localStorage.
 * @param {string} key
 * @param {*}      fallback
 * @returns {*}
 */
function loadLocal(key, fallback = null) {
  try {
    const raw = localStorage.getItem(key);
    return raw !== null ? JSON.parse(raw) : fallback;
  } catch { return fallback; }
}

/**
 * Format a date-time string or Date object for display.
 * @param {string|Date} dt
 * @returns {string}
 */
function formatDateTime(dt) {
  if (!dt) return '—';
  const d = new Date(dt);
  if (isNaN(d)) return String(dt);
  return d.toLocaleString('en-PH', {
    year: 'numeric', month: 'short', day: 'numeric',
    hour: '2-digit', minute: '2-digit',
  });
}

/**
 * Generate a secure 6-digit OTP for email verification.
 * @returns {string} 6-digit numeric string
 */
function generateOtp() {
  const array = new Uint8Array(3);
  crypto.getRandomValues(array);
  const num = (array[0] << 16) | (array[1] << 8) | array[2];
  return String(num % 1000000).padStart(6, '0');
}

/**
 * Check if an OTP matches a stored hash (simple comparison for demo mode).
 * @param {string} otp
 * @param {string} storedHash
 * @returns {boolean}
 */
function otpMatches(otp, storedHash) {
  if (!otp || !storedHash) return false;
  // For demo mode, we store the OTP directly (not hashed) for simplicity
  return otp === storedHash;
}

/**
 * Hash an OTP string (used for demo storage).
 * @param {string} otp
 * @returns {string}
 */
function hashOtp(otp) {
  // Simple hash for demo mode - XOR with timestamp
  const timestamp = Date.now().toString(36);
  let hash = '';
  for (let i = 0; i < otp.length; i++) {
    hash += (parseInt(otp[i], 10) ^ parseInt(timestamp[i % timestamp.length] || '0', 36)).toString(10);
  }
  return hash;
}

// OTP expiry time in milliseconds (10 minutes)
const OTP_EXPIRY_MS = 10 * 60 * 1000;

/**
 * Get OTP expiry timestamp (10 minutes from now).
 * @returns {string} ISO timestamp
 */
function getOtpExpiryTimestamp() {
  return new Date(Date.now() + OTP_EXPIRY_MS).toISOString();
}

/**
 * Serialize rows (array of arrays) to RFC-4180 CSV text.
 * Cells containing commas, quotes or newlines are quoted; quotes are doubled.
 * @param {Array<Array<*>>} rows
 * @returns {string}
 */
function toCsv(rows) {
  return rows
    .map(row => row.map(cell => {
      const value = cell == null ? '' : String(cell);
      return /[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
    }).join(','))
    .join('\r\n');
}

/**
 * Trigger a client-side download of CSV text (UTF-8 BOM prepended for Excel).
 * @param {string} filename
 * @param {string} csv
 */
function downloadCsv(filename, csv) {
  const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

/**
 * Check if an OTP is not expired.
 * @param {string} expiresAt ISO timestamp string
 * @returns {boolean}
 */
function isOtpNotExpired(expiresAt) {
  if (!expiresAt) return false;
  const expiry = new Date(expiresAt);
  if (isNaN(expiry.getTime())) return false;
  return Date.now() < expiry.getTime();
}

/**
 * Field names that represent a place the applicant should pin on a map.
 * Deployed service definitions store these as `type: 'text'`; a map picker is
 * rendered under them (in addition to any explicit `type: 'location'`).
 */
const LOCATION_FIELD_NAMES = [
  'location', 'source_location', 'business_address', 'work_address',
  'origin', 'destination', 'exhumation_site',
];

/**
 * Check whether a dynamic service field should render a map location picker.
 * @param {{name?: string, type?: string}|null} field
 * @returns {boolean}
 */
function isLocationField(field) {
  if (!field) return false;
  return field.type === 'location' || LOCATION_FIELD_NAMES.includes(field.name);
}

/**
 * Format coordinates as a stable "lat, lng" string (6 decimal places).
 * @param {number|string} lat
 * @param {number|string} lng
 * @returns {string}
 */
function formatCoords(lat, lng) {
  return `${Number(lat).toFixed(6)}, ${Number(lng).toFixed(6)}`;
}

export {
  generateReferenceNumber,
  formatFileSize,
  fileIcon,
  showToast,
  escapeHtml,
  getQueryParam,
  saveLocal,
  loadLocal,
  formatDateTime,
  toCsv,
  downloadCsv,
  generateOtp,
  otpMatches,
  hashOtp,
  getOtpExpiryTimestamp,
  isOtpNotExpired,
  isLocationField,
  formatCoords,
  OTP_EXPIRY_MS,
};
