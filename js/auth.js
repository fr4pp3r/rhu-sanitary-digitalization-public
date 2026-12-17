/**
 * auth.js
 * Shared admin-console guard.
 *
 * This is a boot-time UX gate only. Server-side RLS in supabase_schema.sql
 * remains the authorization boundary for every privileged operation.
 */

import { getSupabaseClient } from './supabase.js';

const NOT_AUTHORIZED_REASON = 'not_authorized';

/**
 * Check whether an authenticated user is an active member of staff_members.
 * Fails closed: any query error is treated as "not a staff member".
 * @param {object} sb - Supabase client.
 * @param {object} user - The Supabase auth user.
 * @returns {Promise<object|null>} The active staff row, or null.
 */
async function fetchActiveStaffRow(sb, user) {
  const { data, error } = await sb
    .from('staff_members')
    .select('user_id, email, role, active')
    .eq('user_id', user.id)
    .eq('active', true)
    .maybeSingle();

  if (error) {
    console.warn('Could not verify staff membership:', error.message);
    return null;
  }

  return data || null;
}

/**
 * Guard an admin page. Redirects to the login screen unless the visitor is an
 * active staff member. Offline demo mode (no Supabase SDK) is allowed through
 * so the localStorage demo stays usable.
 * @returns {Promise<{email: string, demo: boolean}|null>} Null when redirected.
 */
async function requireStaffSession() {
  const sb = getSupabaseClient();

  if (!sb) return { email: 'demo@local', demo: true };

  const { data } = await sb.auth.getSession();
  const session = data?.session;
  if (!session) {
    window.location.href = 'login.html';
    return null;
  }

  const staff = await fetchActiveStaffRow(sb, session.user);
  if (!staff) {
    await sb.auth.signOut();
    window.location.href = `login.html?error=${NOT_AUTHORIZED_REASON}`;
    return null;
  }

  return { email: session.user.email || staff.email || '', demo: false };
}

/**
 * Populate the shared admin-email slot after a successful guard.
 * @param {string} email
 */
function showStaffEmail(email) {
  const el = document.getElementById('admin-email');
  if (el) el.textContent = email;
}

export { fetchActiveStaffRow, requireStaffSession, showStaffEmail, NOT_AUTHORIZED_REASON };
