/**
 * Admin console notifications — sourced from the `logs` table.
 *
 * Applicant and inspector actions (new application, receipt / additional
 * document / inspection photo uploads, completed inspections, reports and
 * complaints) are already (or now get) written to `logs` server-side. This
 * module turns recent log rows into a topbar bell and unread badges on the
 * Applications / Inspections / Reports sidebar tabs. Read state is per
 * browser (localStorage), tracked per tab.
 */

// Action string → sidebar tab + icon. These strings are also the `action`
// values written server-side (verify-email.js, uploads/complete.js, db.js).
export const NOTIFY_ACTIONS = {
  'Submitted application':         { tab: 'applications', icon: '📋' },
  'Uploaded payment receipt':      { tab: 'applications', icon: '💳' },
  'Uploaded additional document':  { tab: 'applications', icon: '📎' },
  'Uploaded inspection photo':     { tab: 'inspections', icon: '📷' },
  'Completed inspection':          { tab: 'inspections', icon: '🔎' },
  'Submitted report or complaint': { tab: 'reports', icon: '📣' },
};

const TAB_PAGES = {
  applications: 'applications.html',
  inspections: 'inspections.html',
  reports: 'reports.html',
};

/**
 * Map one log row to a displayable notification, or null when the row is
 * not an event admins should be notified about.
 * @param {{ action?: string, actor_identifier?: string, reference_number?: string, details?: object|null, created_at?: string }} row
 * @returns {{ tab: string, icon: string, text: string, href: string } | null}
 */
export function describeLogEvent(row) {
  if (!row || typeof row !== 'object') return null;
  const def = NOTIFY_ACTIONS[row.action];
  if (!def) return null;
  const details = row.details;
  if (!details || typeof details !== 'object') return null; // malformed/legacy row: skip, never throw
  const ref = row.reference_number || '';
  const actor = row.actor_identifier || 'Someone';

  let text;
  switch (row.action) {
    case 'Submitted application':
      text = `${actor} submitted a new application — ${details.application_type || 'unknown type'}${ref ? ` · ${ref}` : ''}`;
      break;
    case 'Uploaded payment receipt':
      text = `Payment receipt uploaded for ${ref}`;
      break;
    case 'Uploaded additional document':
      text = `Additional document uploaded for ${ref}`;
      break;
    case 'Uploaded inspection photo':
      text = `Inspection photo uploaded for ${ref}`;
      break;
    case 'Completed inspection':
      text = `Inspection completed for ${ref} — ${details.result === 'fail' ? 'FAILED' : 'PASSED'}`;
      break;
    case 'Submitted report or complaint':
      text = `${actor} submitted a ${details.complaint_type === 'complaint' ? 'complaint' : 'report'}${ref ? ` · ${ref}` : ''}`;
      break;
    default:
      return null;
  }

  const tabPage = TAB_PAGES[def.tab];
  const href = def.tab === 'applications' && details.application_id
    ? `review.html?id=${encodeURIComponent(details.application_id)}`
    : tabPage;
  return { tab: def.tab, icon: def.icon, text, href };
}

/**
 * Split rows into per-tab unread counts and a list of unread notifications.
 * Rows are expected newest-first (as fetched); items keep that order.
 * @param {object[]} rows
 * @param {Record<string, number>} [seen] - tab → epoch ms of last viewing
 */
export function computeUnread(rows, seen = {}) {
  const counts = { applications: 0, inspections: 0, reports: 0 };
  const items = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const ev = describeLogEvent(row);
    if (!ev) continue;
    const at = Date.parse(row.created_at || '') || 0;
    if (at > (seen[ev.tab] || 0)) {
      counts[ev.tab] += 1;
      items.push({ id: row.id, ...ev, createdAtMs: at });
    }
  }
  return { counts, items };
}

/** Badge label; caps at "9+" so wide numbers never break the layout. */
export function formatBadgeCount(n) {
  return n > 9 ? '9+' : String(n);
}
