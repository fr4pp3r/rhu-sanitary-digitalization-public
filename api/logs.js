const { getServerClient } = require('./_lib/supabase');
const { sendJson, methodNotAllowed, readString } = require('./_lib/http');

const ACTION_PATTERN = /^[a-zA-Z0-9_.: -]{1,80}$/;

function sanitizeDetails(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};

  const details = {};
  for (const [key, rawValue] of Object.entries(value).slice(0, 20)) {
    const safeKey = readString(key).slice(0, 80);
    if (!safeKey) continue;
    if (rawValue === null || ['string', 'number', 'boolean'].includes(typeof rawValue)) {
      details[safeKey] = typeof rawValue === 'string' ? rawValue.slice(0, 500) : rawValue;
    }
  }
  return details;
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    methodNotAllowed(res, ['POST']);
    return;
  }

  const action = readString(req.body?.action);
  const applicantName = readString(req.body?.applicantName).slice(0, 120);
  const referenceNumber = readString(req.body?.referenceNumber).toUpperCase().slice(0, 64);

  if (!ACTION_PATTERN.test(action)) {
    sendJson(res, 400, { error: { message: 'Invalid log action.' } });
    return;
  }

  try {
    const sb = getServerClient();
    const { error } = await sb.from('logs').insert({
      actor_type: 'applicant',
      actor_identifier: applicantName || 'anonymous',
      reference_number: referenceNumber || null,
      action,
      details: sanitizeDetails(req.body?.details),
    });

    if (error) {
      sendJson(res, 500, { error: { message: 'Unable to record action.' } });
      return;
    }

    sendJson(res, 200, { success: true });
  } catch (error) {
    sendJson(res, 500, { error: { message: 'Unable to record action.' } });
  }
};
