import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { expandPendingApplication } = require('../api/applications/verify-email.js');

test('pending row expands into an application insert with verified email', () => {
  // Given
  const row = {
    id: 'p1',
    reference_number: 'SP-20261218-ABC123',
    email: 'A@Example.com',
    payload: {
      applicant_name: 'Juan Dela Cruz',
      contact_info: '09171234567',
      application_type: 'sanitary_permit_new_renewal',
      fee_amount: 130,
      fee_category: 'Amusement',
      details: { home_address: 'X', business_name: 'Y' },
    },
  };

  // When
  const { applicationInsert, detailRows } = expandPendingApplication(row);

  // Then
  assert.equal(applicationInsert.email, 'A@Example.com');
  assert.equal(applicationInsert.email_verified, true);
  assert.equal(applicationInsert.status, 'pending');
  assert.equal(applicationInsert.reference_number, 'SP-20261218-ABC123');
  assert.equal(applicationInsert.fee_amount, 130);
  assert.equal(applicationInsert.fee_category, 'Amusement');
  assert.equal(applicationInsert.applicant_name, 'Juan Dela Cruz');
});

test('payload details expand into application_details rows with the pending id', () => {
  // Given
  const row = {
    id: 'p1',
    email: 'a@example.com',
    payload: { details: { home_address: 'X', business_name: 'Y' } },
  };

  // When
  const { detailRows } = expandPendingApplication(row);

  // Then
  assert.equal(detailRows.length, 2);
  assert.deepEqual(detailRows[0], { application_id: 'p1', field_name: 'home_address', field_value: 'X' });
  assert.deepEqual(detailRows[1], { application_id: 'p1', field_name: 'business_name', field_value: 'Y' });
});

test('detail values are truncated to the legacy limits', () => {
  // Given
  const row = {
    id: 'p1',
    email: 'a@example.com',
    payload: { details: { ['n'.repeat(130)]: 'v'.repeat(2100) } },
  };

  // When
  const { detailRows } = expandPendingApplication(row);

  // Then
  assert.equal(detailRows.length, 1);
  assert.equal(detailRows[0].field_name.length, 120);
  assert.equal(detailRows[0].field_value.length, 2000);
});
