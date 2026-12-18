/**
 * api/staff.js — POST /api/staff
 * Creates a staff account: Supabase auth user + staff_members row.
 * Caller must be an active staff member (bearer access token).
 */
const { getServerClient } = require('./_lib/supabase');
const { sendJson, methodNotAllowed } = require('./_lib/http');
const { getActiveStaffUser } = require('./_lib/auth');
const { validateStaffInput } = require('./_lib/staff');

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    methodNotAllowed(res, ['POST']);
    return;
  }

  try {
    const sb = getServerClient();

    let staffUser;
    try {
      staffUser = await getActiveStaffUser(sb, req);
    } catch {
      sendJson(res, 500, { error: { message: 'Could not verify staff membership.' } });
      return;
    }
    if (!staffUser) {
      sendJson(res, 401, { error: { message: 'Not authorized.' } });
      return;
    }

    const input = validateStaffInput(req.body || {});
    if (!input.ok) {
      sendJson(res, 400, { error: { message: input.message } });
      return;
    }

    const { data: created, error: createError } = await sb.auth.admin.createUser({
      email: input.email,
      password: input.password,
      email_confirm: true,
    });

    if (createError) {
      const duplicate = /already|registered|exists/i.test(createError.message || '');
      sendJson(res, duplicate ? 409 : 502, { error: { message: duplicate ? 'An account with that email already exists.' : 'Could not create the account.' } });
      return;
    }

    const user = created?.user;
    if (!user?.id) {
      sendJson(res, 502, { error: { message: 'Could not create the account.' } });
      return;
    }

    const { data: staff, error: insertError } = await sb
      .from('staff_members')
      .insert({ user_id: user.id, email: input.email, role: input.role })
      .select('user_id, email, role, active')
      .single();

    if (insertError) {
      // Don't leave an auth user behind with no staff row.
      await sb.auth.admin.deleteUser(user.id);
      sendJson(res, 500, { error: { message: 'Could not register the staff member.' } });
      return;
    }

    await sb.from('logs').insert({
      actor_type: 'admin',
      actor_identifier: staffUser.email || 'staff',
      action: 'Created staff account',
      details: { email: input.email, role: input.role },
    });

    sendJson(res, 200, { success: true, staff });
  } catch {
    sendJson(res, 500, { error: { message: 'Unable to create staff account.' } });
  }
};
