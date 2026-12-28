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

import { getSupabaseClient } from './supabase.js';
import { loadLocal, saveLocal, escapeHtml } from './utils.js';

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
  // logAdminAction stores the reference inside details; other writers set the column.
  const ref = row.reference_number || details.reference_number || '';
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
      text = `Inspection completed${ref ? ` for ${ref}` : ''} — ${details.result === 'fail' ? 'FAILED' : 'PASSED'}`;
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

// ─── Runtime (admin pages only) ───────────────────────────────────────────────

const SEEN_KEY = 'rhu_admin_seen';
const DEMO_LOGS_KEY = 'rhu_logs'; // db.js demo store
const POLL_INTERVAL_MS = 30000;
const PANEL_LIMIT = 15;

function seenMap() {
  const seen = loadLocal(SEEN_KEY, {});
  return seen && typeof seen === 'object' ? seen : {};
}

function markTabSeen(tab) {
  if (!TAB_PAGES[tab]) return;
  const seen = seenMap();
  seen[tab] = Date.now();
  saveLocal(SEEN_KEY, seen);
}

/** Which sidebar tab does the current page belong to? */
function pageTab() {
  const page = (location.pathname.split('/').pop() || '').toLowerCase();
  if (page === 'applications.html' || page === 'review.html') return 'applications';
  if (page === 'inspections.html') return 'inspections';
  if (page === 'reports.html') return 'reports';
  return null;
}

async function fetchEventRows() {
  const sb = getSupabaseClient();
  if (sb) {
    const { data, error } = await sb
      .from('logs')
      .select('*')
      .in('action', Object.keys(NOTIFY_ACTIONS))
      .order('created_at', { ascending: false })
      .limit(50);
    if (error) {
      console.warn('Notifications unavailable:', error.message);
      return [];
    }
    return data || [];
  }

  // Demo / offline mode: db.js keeps logs in localStorage.
  return loadLocal(DEMO_LOGS_KEY, [])
    .filter(row => NOTIFY_ACTIONS[row?.action])
    .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
    .slice(0, 50);
}

function timeAgo(ms) {
  const mins = Math.floor((Date.now() - ms) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function renderBadges(counts) {
  for (const [tab, page] of Object.entries(TAB_PAGES)) {
    const link = document.querySelector(`.sidebar-nav a[href$="${page}"]`);
    if (!link) continue;
    const existing = link.querySelector('.nav-badge');
    const n = counts[tab] || 0;
    if (n > 0) {
      if (existing) existing.textContent = formatBadgeCount(n);
      else {
        const badge = document.createElement('span');
        badge.className = 'nav-badge';
        badge.textContent = formatBadgeCount(n);
        link.appendChild(badge);
      }
    } else if (existing) existing.remove();
  }
}

function ensureBellShell() {
  const topbar = document.querySelector('.admin-topbar');
  if (!topbar) return null;
  let wrap = topbar.querySelector('.notif-wrap');
  if (!wrap) {
    wrap = document.createElement('div');
    wrap.className = 'notif-wrap';
    wrap.innerHTML = `
      <button type="button" class="notif-bell" aria-label="Notifications" aria-expanded="false">🔔<span class="notif-count" hidden></span></button>
      <div class="notif-panel" hidden>
        <div class="notif-head"><span>Notifications</span><button type="button" class="notif-mark-read">Mark all read</button></div>
        <div class="notif-list"></div>
      </div>`;
    const email = topbar.querySelector('#admin-email');
    if (email) topbar.insertBefore(wrap, email);
    else topbar.appendChild(wrap);
  }
  return wrap;
}

function renderBell(rows, items) {
  const wrap = ensureBellShell();
  if (!wrap) return;

  const countEl = wrap.querySelector('.notif-count');
  if (items.length > 0) {
    countEl.textContent = formatBadgeCount(items.length);
    countEl.hidden = false;
  } else {
    countEl.hidden = true;
  }

  const unreadIds = new Set(items.map(item => item.id));
  const shown = (rows || [])
    .map(row => {
      const ev = describeLogEvent(row);
      return ev ? { id: row.id, createdAtMs: Date.parse(row.created_at || '') || 0, ...ev } : null;
    })
    .filter(Boolean)
    .slice(0, PANEL_LIMIT);

  const list = wrap.querySelector('.notif-list');
  list.innerHTML = shown.length === 0
    ? '<div class="notif-empty">No notifications yet.</div>'
    : shown.map(ev => `
      <a class="notif-item${unreadIds.has(ev.id) ? ' unread' : ''}" href="${escapeHtml(ev.href)}">
        <span class="notif-icon">${ev.icon}</span>
        <span class="notif-body"><span>${escapeHtml(ev.text)}</span><small>${escapeHtml(timeAgo(ev.createdAtMs))}</small></span>
      </a>`).join('');
}

function wireBell(wrap, refresh) {
  if (!wrap) return;
  const bell = wrap.querySelector('.notif-bell');
  const panel = wrap.querySelector('.notif-panel');
  const close = () => { panel.hidden = true; bell.setAttribute('aria-expanded', 'false'); };

  bell.addEventListener('click', e => {
    e.stopPropagation();
    panel.hidden = !panel.hidden;
    bell.setAttribute('aria-expanded', String(!panel.hidden));
  });
  panel.addEventListener('click', e => e.stopPropagation());
  wrap.querySelector('.notif-mark-read').addEventListener('click', () => {
    saveLocal(SEEN_KEY, { applications: Date.now(), inspections: Date.now(), reports: Date.now() });
    close();
    refresh();
  });
  document.addEventListener('click', close);
  document.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
}

async function refresh() {
  try {
    const rows = await fetchEventRows();
    const { counts, items } = computeUnread(rows, seenMap());
    renderBadges(counts);
    renderBell(rows, items);
  } catch (err) {
    console.warn('Notification refresh failed:', err);
  }
}

// Module scripts run after parsing, so the DOM is ready here. Guard: admin
// pages have a .sidebar-nav; public pages load this file never (or no-op).
if (typeof document !== 'undefined' && document.querySelector('.sidebar-nav')) {
  const tab = pageTab();
  if (tab) markTabSeen(tab);
  wireBell(ensureBellShell(), refresh);
  refresh();
  setInterval(refresh, POLL_INTERVAL_MS);
  window.addEventListener('focus', refresh);
}
