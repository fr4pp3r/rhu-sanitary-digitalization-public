import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { validateNotifyInput, buildNotificationEmail, sendEmail } = require('../api/_lib/notify.js');

test('notify input accepts a reference number and normalizes the event', () => {
  // When
  const result = validateNotifyInput({
    reference_number: ' SP-20261218-ABC123 ',
    event: { type: ' status ', title: '  Status update ', lines: ['Line one', '', 42, 'Line two'] },
  });

  // Then
  assert.equal(result.ok, true);
  assert.equal(result.referenceNumber, 'SP-20261218-ABC123');
  assert.equal(result.event.type, 'status');
  assert.equal(result.event.title, 'Status update');
  assert.deepEqual(result.event.lines, ['Line one', 'Line two']);
});

test('notify input requires a target and an event title', () => {
  // Then
  assert.equal(validateNotifyInput({ event: { title: 'x' } }).ok, false);
  assert.equal(validateNotifyInput({ reference_number: 'SP-1' }).ok, false);
  assert.equal(validateNotifyInput({ application_id: 'not-a-uuid', event: { title: 'x' } }).ok, false);
  assert.equal(
    validateNotifyInput({ application_id: '123e4567-e89b-12d3-a456-426614174000', event: { title: 'x' } }).ok,
    true,
  );
});

test('email builder escapes applicant-facing text and includes the reference number', () => {
  // When
  const message = buildNotificationEmail(
    { reference_number: 'SP-1', email: ' applicant@example.com ' },
    { type: 'feedback', title: 'New message', lines: ['<script>alert(1)</script>'] },
  );

  // Then
  assert.equal(message.to, 'applicant@example.com');
  assert.equal(message.subject, 'New message — application SP-1');
  assert.equal(message.html.includes('<script>'), false);
  assert.equal(message.html.includes('&lt;script&gt;'), true);
  assert.equal(message.html.includes('SP-1'), true);
});

test('email builder returns null without an applicant email', () => {
  // When / Then
  assert.equal(
    buildNotificationEmail({ reference_number: 'SP-1' }, { type: 'status', title: 't', lines: [] }),
    null,
  );
});

test('sendEmail only logs in demo mode without RESEND_API_KEY', async () => {
  // Given
  const previous = process.env.RESEND_API_KEY;
  delete process.env.RESEND_API_KEY;

  try {
    // When
    const result = await sendEmail({ to: 'a@b.c', subject: 's', html: '<p>x</p>' });

    // Then
    assert.equal(result.sent, false);
    assert.equal(result.reason, 'demo_mode');
  } finally {
    if (previous !== undefined) process.env.RESEND_API_KEY = previous;
  }
});

test('sendEmail posts the message to the Resend API', async () => {
  // Given
  const previous = { key: process.env.RESEND_API_KEY, fetch: globalThis.fetch };
  process.env.RESEND_API_KEY = 'test-key';
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options });
    return { ok: true, json: async () => ({ id: 'email-1' }) };
  };

  try {
    // When
    const result = await sendEmail({ to: 'a@b.c', subject: 's', html: '<p>x</p>' });

    // Then
    assert.equal(result.sent, true);
    assert.equal(result.id, 'email-1');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://api.resend.com/emails');
    assert.equal(calls[0].options.headers.Authorization, 'Bearer test-key');
    assert.equal(JSON.parse(calls[0].options.body).to, 'a@b.c');
  } finally {
    globalThis.fetch = previous.fetch;
    if (previous.key !== undefined) process.env.RESEND_API_KEY = previous.key;
    else delete process.env.RESEND_API_KEY;
  }
});

test('sendEmail reports provider errors without throwing', async () => {
  // Given
  const previous = { key: process.env.RESEND_API_KEY, fetch: globalThis.fetch };
  process.env.RESEND_API_KEY = 'test-key';
  globalThis.fetch = async () => ({ ok: false, status: 422, text: async () => 'nope' });

  try {
    // When
    const result = await sendEmail({ to: 'a@b.c', subject: 's', html: '<p>x</p>' });

    // Then
    assert.equal(result.sent, false);
    assert.equal(result.reason, 'provider_error');
  } finally {
    globalThis.fetch = previous.fetch;
    if (previous.key !== undefined) process.env.RESEND_API_KEY = previous.key;
    else delete process.env.RESEND_API_KEY;
  }
});
