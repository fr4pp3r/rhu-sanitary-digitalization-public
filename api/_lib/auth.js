const { readString } = require('./http');

function getApplicantContact(req) {
  return readString(req?.headers?.['x-application-contact']);
}

function getBearerToken(req) {
  const authorization = readString(req?.headers?.authorization);
  if (!authorization.toLowerCase().startsWith('bearer ')) return '';
  return readString(authorization.slice(7));
}

function resolveApplicationAccess(application, options = {}) {
  const staffUser = options.staffUser;
  if (staffUser?.active === true) return 'staff';

  const providedContact = options.applicantContact;
  if (!providedContact) return 'legacy';

  const storedContact = application?.contact_info || '';
  const storedEmail = application?.email || '';

  const normalizedProvided = String(providedContact).trim().toLowerCase();
  const normalizedStoredContact = String(storedContact).trim().toLowerCase();
  const normalizedStoredEmail = String(storedEmail).trim().toLowerCase();

  if (normalizedProvided === normalizedStoredContact || normalizedProvided === normalizedStoredEmail) {
    return 'applicant';
  }

  return null;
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
    applicantContact: getApplicantContact(req),
  });

  return access ? { access, staffUser } : null;
}

module.exports = {
  authorizeApplicationAccess,
  getActiveStaffUser,
  getApplicantContact,
  getBearerToken,
  resolveApplicationAccess,
};
