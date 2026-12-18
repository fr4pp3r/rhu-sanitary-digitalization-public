const { getServerClient } = require('./_lib/supabase');
const { sendJson, methodNotAllowed } = require('./_lib/http');
const { getActiveStaffUser } = require('./_lib/auth');
const { validateNotifyInput, buildNotificationEmail, sendEmail } = require('./_lib/notify');

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    methodNotAllowed(res, ['POST']);
    return;
  }

  try {
    const sb = getServerClient();
    const staffUser = await getActiveStaffUser(sb, req);
    if (!staffUser) {
      sendJson(res, 401, { error: { message: 'Active staff authentication required.' } });
      return;
    }

    const input = validateNotifyInput(req.body);
    if (!input.ok) {
      sendJson(res, 400, { error: { message: input.message } });
      return;
    }

    let query = sb
      .from('applications')
      .select('id, reference_number, applicant_name, application_type, email');
    query = input.referenceNumber
      ? query.eq('reference_number', input.referenceNumber)
      : query.eq('id', input.applicationId);
    const { data: application, error } = await query.maybeSingle();
    if (error) {
      sendJson(res, 500, { error: { message: 'Could not look up the application.' } });
      return;
    }
    if (!application) {
      sendJson(res, 404, { error: { message: 'Application not found.' } });
      return;
    }

    const message = buildNotificationEmail(application, input.event);
    if (!message) {
      sendJson(res, 200, { data: { sent: false, reason: 'no_email' } });
      return;
    }

    const result = await sendEmail(message);
    if (result.reason === 'provider_error') {
      sendJson(res, 502, { error: { message: 'Email provider rejected the notification.' } });
      return;
    }
    sendJson(res, 200, { data: result });
  } catch (error) {
    console.error('notify endpoint error:', error);
    sendJson(res, 500, { error: { message: 'Internal server error.' } });
  }
};
