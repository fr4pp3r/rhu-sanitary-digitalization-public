import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const nodemailer = require('nodemailer');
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

test('sendEmail only logs in demo mode without SMTP_USER/SMTP_PASS', async () => {
  // Given
  const previous = { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS };
  delete process.env.SMTP_USER;
  delete process.env.SMTP_PASS;

  try {
    // When
    const result = await sendEmail({ to: 'a@b.c', subject: 's', html: '<p>x</p>' });

    // Then
    assert.equal(result.sent, false);
    assert.equal(result.reason, 'demo_mode');
  } finally {
    if (previous.user !== undefined) process.env.SMTP_USER = previous.user;
    if (previous.pass !== undefined) process.env.SMTP_PASS = previous.pass;
  }
});

test('sendEmail sends the message through the SMTP transport', async () => {
  // Given
  const previous = {
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS,
    name: process.env.MAIL_FROM_NAME,
    host: process.env.SMTP_HOST,
    port: process.env.SMTP_PORT,
    createTransport: nodemailer.createTransport,
  };
  process.env.SMTP_USER = 'rhu.narra@gmail.com';
  process.env.SMTP_PASS = 'abcd efgh ijkl mnop'; // spaced form must be stripped
  process.env.MAIL_FROM_NAME = 'RHU Sanitary Permit Portal';
  delete process.env.SMTP_HOST;
  delete process.env.SMTP_PORT;

  const transportConfigs = [];
  const sentMessages = [];
  nodemailer.createTransport = (config) => {
    transportConfigs.push(config);
    return {
      sendMail: async (message) => {
        sentMessages.push(message);
        return { messageId: 'email-1' };
      },
    };
  };

  try {
    // When
    const result = await sendEmail({ to: 'a@b.c', subject: 's', html: '<p>x</p>' });

    // Then
    assert.equal(result.sent, true);
    assert.equal(result.id, 'email-1');
    assert.equal(transportConfigs.length, 1);
    assert.equal(transportConfigs[0].host, 'smtp.gmail.com');
    assert.equal(transportConfigs[0].port, 465);
    assert.equal(transportConfigs[0].secure, true);
    assert.equal(transportConfigs[0].auth.user, 'rhu.narra@gmail.com');
    assert.equal(transportConfigs[0].auth.pass, 'abcdefghijklmnop'); // spaces stripped
    assert.equal(sentMessages.length, 1);
    assert.equal(sentMessages[0].to, 'a@b.c');
    assert.equal(sentMessages[0].subject, 's');
    assert.equal(sentMessages[0].html, '<p>x</p>');
    assert.equal(sentMessages[0].from, '"RHU Sanitary Permit Portal" <rhu.narra@gmail.com>');
  } finally {
    nodemailer.createTransport = previous.createTransport;
    if (previous.user !== undefined) process.env.SMTP_USER = previous.user;
    else delete process.env.SMTP_USER;
    if (previous.pass !== undefined) process.env.SMTP_PASS = previous.pass;
    else delete process.env.SMTP_PASS;
    if (previous.name !== undefined) process.env.MAIL_FROM_NAME = previous.name;
    else delete process.env.MAIL_FROM_NAME;
    if (previous.host !== undefined) process.env.SMTP_HOST = previous.host;
    if (previous.port !== undefined) process.env.SMTP_PORT = previous.port;
  }
});

test('sendEmail reports provider errors without throwing', async () => {
  // Given
  const previous = {
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS,
    createTransport: nodemailer.createTransport,
  };
  process.env.SMTP_USER = 'rhu.narra@gmail.com';
  process.env.SMTP_PASS = 'test-pass';
  nodemailer.createTransport = () => ({
    sendMail: async () => { throw new Error('SMTP connection refused'); },
  });

  try {
    // When
    const result = await sendEmail({ to: 'a@b.c', subject: 's', html: '<p>x</p>' });

    // Then
    assert.equal(result.sent, false);
    assert.equal(result.reason, 'provider_error');
  } finally {
    nodemailer.createTransport = previous.createTransport;
    if (previous.user !== undefined) process.env.SMTP_USER = previous.user;
    else delete process.env.SMTP_USER;
    if (previous.pass !== undefined) process.env.SMTP_PASS = previous.pass;
    else delete process.env.SMTP_PASS;
  }
});
