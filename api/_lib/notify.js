/**
 * notify.js
 * Applicant email notification helpers for POST /api/notify.
 * Sends through the Brevo transactional API, which verifies a single sender
 * address (no owned domain required).
 */

const BREVO_ENDPOINT = 'https://api.brevo.com/v3/smtp/email';
const DEFAULT_SENDER_NAME = 'RHU Sanitary Permit Portal';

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
 * @returns {{ to: string, subject: string, html: string } | null}
 */
function buildNotificationEmail(application, event) {
  const to = typeof application?.email === 'string' ? application.email.trim() : '';
  if (!to) return null;

  const reference = String(application.reference_number || '');
  const body = event.lines.length > 0
    ? event.lines.map((line) => `<p>${escapeHtml(line)}</p>`).join('')
    : '<p>Your application has a new update.</p>';

  return {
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
 * Send via the Brevo HTTP API. The sender must be a verified sender address
 * in the Brevo account (MAIL_FROM). Without BREVO_API_KEY the message is only
 * logged (demo mode).
 * @param {{ to: string, subject: string, html: string }} message
 * @returns {Promise<{ sent: boolean, reason?: string, id?: string }>}
 */
async function sendEmail(message) {
  const apiKey = process.env.BREVO_API_KEY;
  if (!apiKey) {
    console.log(`[DEMO] Email not sent (no BREVO_API_KEY). To: ${message.to} — ${message.subject}`);
    return { sent: false, reason: 'demo_mode' };
  }

  const senderEmail = process.env.MAIL_FROM;
  if (!senderEmail) {
    console.error('MAIL_FROM is not set — Brevo needs a verified sender email address.');
    return { sent: false, reason: 'provider_error' };
  }

  let response;
  try {
    response = await fetch(BREVO_ENDPOINT, {
      method: 'POST',
      headers: {
        'api-key': apiKey,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        sender: {
          email: senderEmail,
          name: process.env.MAIL_FROM_NAME || DEFAULT_SENDER_NAME,
        },
        to: [{ email: message.to }],
        subject: message.subject,
        htmlContent: message.html,
      }),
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
  return { sent: true, id: payload.messageId };
}

module.exports = {
  buildNotificationEmail,
  escapeHtml,
  sendEmail,
  validateNotifyInput,
};
