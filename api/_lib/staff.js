const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const STAFF_ROLES = new Set(['admin', 'inspector']);
const MIN_PASSWORD_LENGTH = 8;

/**
 * Validate and normalize a staff account payload for POST /api/staff.
 * @param {{ email?: unknown, password?: unknown, role?: unknown }} input
 * @returns {{ ok: true, email: string, password: string, role: string } | { ok: false, message: string }}
 */
function validateStaffInput(input) {
  const email = typeof input?.email === 'string' ? input.email.trim().toLowerCase() : '';
  const password = typeof input?.password === 'string' ? input.password : '';
  const role = typeof input?.role === 'string' && input.role.trim() ? input.role.trim() : 'admin';

  if (!EMAIL_PATTERN.test(email) || email.length > 254) {
    return { ok: false, message: 'A valid email address is required.' };
  }
  if (password.length < MIN_PASSWORD_LENGTH || password.length > 128) {
    return { ok: false, message: `Temporary password must be ${MIN_PASSWORD_LENGTH}-128 characters.` };
  }
  if (!STAFF_ROLES.has(role)) {
    return { ok: false, message: 'Role must be admin or inspector.' };
  }

  return { ok: true, email, password, role };
}

module.exports = { validateStaffInput, MIN_PASSWORD_LENGTH };
