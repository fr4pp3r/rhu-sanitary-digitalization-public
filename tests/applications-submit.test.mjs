import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const handler = require('../api/applications.js');

function stubRes() {
  return {
    code: null,
    body: null,
    setHeader() {},
    status(code) { this.code = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
}

const BASE_BODY = {
  applicant_name: 'Juan Dela Cruz',
  contact_info: '09171234567',
  application_type: 'sanitary_permit_new_renewal',
  details: {},
};

test('submission without an email is rejected (email is required)', async () => {
  // Given
  const res = stubRes();

  // When
  await handler({ method: 'POST', body: { ...BASE_BODY } }, res);

  // Then — 400 before any Supabase work; currently falls through to a 500
  assert.equal(res.code, 400);
});

test('submission with a malformed email is rejected', async () => {
  // Given
  const res = stubRes();

  // When
  await handler({ method: 'POST', body: { ...BASE_BODY, email_address: 'not-an-email' } }, res);

  // Then
  assert.equal(res.code, 400);
});
