const { createHash, randomBytes, timingSafeEqual } = require('node:crypto');
const { readString } = require('./http');

const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/;

function createApplicantToken() {
  return randomBytes(32).toString('base64url');
}

function hashApplicantToken(token) {
  const value = readString(token);
  if (!value) throw new TypeError('Applicant access token is required.');
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function tokenHashesMatch(token, storedHash) {
  if (!SHA256_HEX_PATTERN.test(String(storedHash || ''))) return false;

  try {
    const providedHash = Buffer.from(hashApplicantToken(token), 'hex');
    const expectedHash = Buffer.from(String(storedHash), 'hex');
    return timingSafeEqual(providedHash, expectedHash);
  } catch {
    return false;
  }
}

function getApplicantToken(req) {
  return readString(req?.headers?.['x-application-access-token']);
}

function getBearerToken(req) {
  const authorization = readString(req?.headers?.authorization);
  if (!authorization.toLowerCase().startsWith('bearer ')) return '';
  return readString(authorization.slice(7));
}

function resolveApplicationAccess(application, options = {}) {
  const staffUser = options.staffUser;
  if (staffUser?.active === true) return 'staff';

  const storedHash = application?.access_token_hash || null;
  if (!storedHash) return 'legacy';

  return tokenHashesMatch(options.applicantToken, storedHash) ? 'applicant' : null;
}

async function getActiveStaffUser(sb, req) {
  const accessToken = getBearerToken(req);
  if (!accessToken) return null;

  const { data, error: userError } = await sb.auth.getUser(accessToken);
  if (userError || !data?.user) return null;

  const { data: staff, error: staffError } = await sb
    .from('staff_members')
    .select('user_id, email, active')
    .eq('user_id', data.user.id)
    .eq('active', true)
    .maybeSingle();

  if (staffError) throw new Error(`Could not verify staff membership: ${staffError.message}`);
  if (!staff) return null;

  return { id: staff.user_id, email: staff.email, active: true };
}

async function authorizeApplicationAccess(sb, req, application) {
  const staffUser = await getActiveStaffUser(sb, req);
  const access = resolveApplicationAccess(application, {
    staffUser,
    applicantToken: getApplicantToken(req),
  });

  return access ? { access, staffUser } : null;
}

module.exports = {
  authorizeApplicationAccess,
  createApplicantToken,
  getActiveStaffUser,
  getApplicantToken,
  getBearerToken,
  hashApplicantToken,
  resolveApplicationAccess,
  tokenHashesMatch,
};
