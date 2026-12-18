/**
 * notify.js
 * Applicant email notification helpers for POST /api/notify.
 */

const RESEND_ENDPOINT = 'https://api.resend.com/emails';
const DEFAULT_FROM = 'RHU Sanitary Permit Portal <onboarding@resend.dev>';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Validate and normalize a notify payload.
 * @param {unknown} body
 * @returns {{ ok: true, referenceNumber: string, applicationId: string,
 *            event: { type: string, title: string, lines: string[] } }
 *          | { ok: false, message: string }}
 */
function validateNotifyInput(body) {
  const input = body && typeof body === 'object' ? body : {};
  const referenceNumber = typeof input.reference_number === 'string' ? input.reference_number.trim() : '';
  const applicationId = typeof input.application_id === 'string' ? input.application_id.trim() : '';

  if (!referenceNumber && !applicationId) {
    return { ok: false, message: 'A reference number or application id is required.' };
  }
  if (applicationId && !UUID_PATTERN.test(applicationId)) {
    return { ok: false, message: 'Invalid application id.' };
  }

  const event = input.event && typeof input.event === 'object' ? input.event : null;
  const title = typeof event?.title === 'string' ? event.title.trim().slice(0, 200) : '';
  if (!title) {
    return { ok: false, message: 'An event title is required.' };
  }

  const type = typeof event.type === 'string' && event.type.trim() ? event.type.trim().slice(0, 40) : 'other';
  const lines = (Array.isArray(event.lines) ? event.lines : [])
    .map((line) => (typeof line === 'string' ? line.trim().slice(0, 500) : ''))
    .filter(Boolean)
    .slice(0, 10);

  return { ok: true, referenceNumber, applicationId, event: { type, title, lines } };
}

/**
 * Build the outgoing email message, or null when the application has no
 * email address on file.
 * @param {{ email?: string|null, reference_number?: string|null }} application
 * @param {{ type: string, title: string, lines: string[] }} event
 * @returns {{ from: string, to: string, subject: string, html: string } | null}
 */
function buildNotificationEmail(application, event) {
  const to = typeof application?.email === 'string' ? application.email.trim() : '';
  if (!to) return null;

  const reference = String(application.reference_number || '');
  const body = event.lines.length > 0
    ? event.lines.map((line) => `<p>${escapeHtml(line)}</p>`).join('')
    : '<p>Your application has a new update.</p>';

  return {
    from: process.env.MAIL_FROM || DEFAULT_FROM,
    to,
    subject: `${event.title} — application ${reference}`.trim(),
    html: [
      `<h2>${escapeHtml(event.title)}</h2>`,
      body,
      `<p>Reference number: <strong>${escapeHtml(reference)}</strong></p>`,
    ].join(''),
  };
}

/**
 * Send via the Resend HTTP API. Without RESEND_API_KEY the message is only
 * logged (demo mode), mirroring OTP handling in api/applications.js.
 * @param {{ from: string, to: string, subject: string, html: string }} message
 * @returns {Promise<{ sent: boolean, reason?: string, id?: string }>}
 */
async function sendEmail(message) {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    console.log(`[DEMO] Email not sent (no RESEND_API_KEY). To: ${message.to} — ${message.subject}`);
    return { sent: false, reason: 'demo_mode' };
  }

  let response;
  try {
    response = await fetch(RESEND_ENDPOINT, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(message),
    });
  } catch (error) {
    console.error('Email provider request failed:', error);
    return { sent: false, reason: 'provider_error' };
  }

  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    console.error(`Email provider rejected message (${response.status}): ${detail.slice(0, 300)}`);
    return { sent: false, reason: 'provider_error' };
  }

  const payload = await response.json().catch(() => ({}));
  return { sent: true, id: payload.id };
}

module.exports = {
  buildNotificationEmail,
  escapeHtml,
  sendEmail,
  validateNotifyInput,
};
