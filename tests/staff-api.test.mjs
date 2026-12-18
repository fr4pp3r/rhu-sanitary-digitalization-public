import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { validateStaffInput, MIN_PASSWORD_LENGTH } = require('../api/_lib/staff.js');

test('staff input accepts and normalizes a valid payload', () => {
  // When
  const result = validateStaffInput({ email: '  Staff@Example.COM ', password: 'temp-pass-123', role: 'inspector' });

  // Then
  assert.equal(result.ok, true);
  assert.equal(result.email, 'staff@example.com');
  assert.equal(result.role, 'inspector');
  assert.equal(result.password, 'temp-pass-123');
});

test('staff input defaults role to admin', () => {
  // When
  const result = validateStaffInput({ email: 'staff@example.com', password: 'temp-pass-123' });

  // Then
  assert.equal(result.ok, true);
  assert.equal(result.role, 'admin');
});

test('staff input rejects invalid email, short password, and unknown role', () => {
  // Given
  const base = { email: 'staff@example.com', password: 'a'.repeat(MIN_PASSWORD_LENGTH), role: 'admin' };

  // When
  const results = [
    validateStaffInput({ ...base, email: 'not-an-email' }),
    validateStaffInput({ ...base, email: '' }),
    validateStaffInput({ ...base, password: 'short' }),
    validateStaffInput({ ...base, password: '' }),
    validateStaffInput({ ...base, role: 'superadmin' }),
    validateStaffInput({}),
  ];

  // Then
  assert.equal(results.every((result) => result.ok === false && typeof result.message === 'string'), true);
});
