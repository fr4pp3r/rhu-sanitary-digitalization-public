import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  createApplicantToken,
  hashApplicantToken,
  tokenHashesMatch,
  resolveApplicationAccess,
} = require('../api/_lib/auth.js');
const { projectApplicationStatus } = require('../api/_lib/status.js');
const {
  createUploadPath,
  validateUploadCompletion,
} = require('../api/_lib/uploads.js');

const APPLICATION_ID = '11111111-1111-4111-8111-111111111111';

test('applicant token is 32 random bytes encoded as base64url', () => {
  // Given
  const expectedLength = 43;

  // When
  const first = createApplicantToken();
  const second = createApplicantToken();

  // Then
  assert.match(first, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(Buffer.from(first, 'base64url').length, 32);
  assert.notEqual(first, second);
});

test('applicant token hash is deterministic SHA-256 hex', () => {
  // Given
  const token = 'applicant-token-for-test';

  // When
  const actual = hashApplicantToken(token);

  // Then
  const expected = createHash('sha256').update(token, 'utf8').digest('hex');
  assert.equal(actual, expected);
  assert.match(actual, /^[a-f0-9]{64}$/);
});

test('token hash comparison accepts only matching well-formed hashes', () => {
  // Given
  const token = 'correct-token';
  const expected = hashApplicantToken(token);

  // When
  const exact = tokenHashesMatch(token, expected);
  const different = tokenHashesMatch('wrong-token', expected);
  const malformedStored = tokenHashesMatch(token, 'not-a-sha256-hash');
  const malformedProvided = tokenHashesMatch(token, 'z'.repeat(64));

  // Then
  assert.equal(exact, true);
  assert.equal(different, false);
  assert.equal(malformedStored, false);
  assert.equal(malformedProvided, false);
});

test('application access resolves staff, applicant, and approved legacy access', () => {
  // Given
  const token = 'matching-applicant-token';
  const application = {
    id: APPLICATION_ID,
    access_token_hash: hashApplicantToken(token),
  };

  // When
  const staff = resolveApplicationAccess(application, {
    staffUser: { id: 'staff-1', active: true },
    applicantToken: 'wrong-token',
  });
  const applicant = resolveApplicationAccess(application, {
    staffUser: null,
    applicantToken: token,
  });
  const ordinaryUser = resolveApplicationAccess(application, {
    staffUser: { id: 'ordinary-user', active: false },
    applicantToken: 'wrong-token',
  });
  const missingNewToken = resolveApplicationAccess(application, {
    staffUser: null,
    applicantToken: '',
  });
  const legacy = resolveApplicationAccess(
    { id: APPLICATION_ID, access_token_hash: null },
    { staffUser: null, applicantToken: '' },
  );

  // Then
  assert.equal(staff, 'staff');
  assert.equal(applicant, 'applicant');
  assert.equal(ordinaryUser, null);
  assert.equal(missingNewToken, null);
  assert.equal(legacy, 'legacy');
});

test('status projection returns only authorized application data and signed files', () => {
  // Given
  const application = {
    id: APPLICATION_ID,
    reference_number: 'SP-20260925-ABC123',
    applicant_name: 'Maria Dela Cruz',
    contact_info: '09171234567',
    application_type: 'health_card_non_food_handlers_green',
    fee_amount: 130,
    fee_category: null,
    status: 'pending',
    created_at: '2026-09-25T00:00:00.000Z',
    updated_at: '2026-09-25T00:00:00.000Z',
    access_token_hash: 'a'.repeat(64),
  };
  const details = [
    { id: 1, application_id: APPLICATION_ID, field_name: 'business_name', field_value: 'Narra Store' },
    { id: 2, application_id: 'other-application', field_name: 'secret', field_value: 'must not leak' },
  ];
  const files = [
    {
      id: 10,
      application_id: APPLICATION_ID,
      file_name: 'application.pdf',
      file_type: 'application/pdf',
      file_size: 1024,
      file_url: 'https://legacy.example/public.pdf',
      storage_path: `${APPLICATION_ID}/secret.pdf`,
      created_at: '2026-09-25T00:01:00.000Z',
    },
    {
      id: 11,
      application_id: 'other-application',
      file_name: 'other.pdf',
      storage_path: 'other/secret.pdf',
    },
  ];
  const feedback = [
    { id: 20, application_id: APPLICATION_ID, message: 'Please bring an ID.', created_at: '2026-09-25T00:02:00.000Z' },
    { id: 21, application_id: 'other-application', message: 'private', created_at: '2026-09-25T00:02:00.000Z' },
  ];
  const seminars = [
    { id: 30, application_id: APPLICATION_ID, seminar_type: 'health', scheduled_at: '2026-09-26T01:00:00.000Z', location: 'RHU', notes: 'Bring ID' },
    { id: 31, application_id: 'other-application', seminar_type: 'private', location: 'private' },
  ];
  const signedUrlsById = new Map([[10, 'https://signed.example/application.pdf?token=short-lived']]);

  // When
  const result = projectApplicationStatus({ application, details, files, feedback, seminars }, signedUrlsById);

  // Then
  assert.equal(result.reference_number, application.reference_number);
  assert.equal('contact_info' in result, false);
  assert.equal('access_token_hash' in result, false);
  assert.equal(result.application_details.length, 1);
  assert.equal(result.application_details.some((row) => row.field_value === 'must not leak'), false);
  assert.equal(result.feedback.length, 1);
  assert.equal(result.feedback.some((row) => row.message === 'private'), false);
  assert.equal(result.seminars.length, 1);
  assert.equal(result.seminars.some((row) => row.location === 'private'), false);
  assert.equal(result.uploaded_files.length, 1);
  assert.equal(result.files[0].file_url, signedUrlsById.get(10));
  assert.equal('storage_path' in result.files[0], false);
  assert.equal('file_size' in result.files[0], true);
});

test('upload path is server-owned, application-bound, and uses a safe extension', () => {
  // Given
  const input = {
    applicationId: APPLICATION_ID,
    fileName: '../../unsafe report.PDF',
    fileType: 'application/pdf',
    fileSize: 1024,
    randomId: 'a'.repeat(32),
  };

  // When
  const path = createUploadPath(input);

  // Then
  assert.equal(path, `${APPLICATION_ID}/${'a'.repeat(32)}.pdf`);
  assert.equal(path.includes('unsafe'), false);
  assert.equal(path.includes('..'), false);
});

test('upload completion accepts only the exact pending session metadata', () => {
  // Given
  const session = {
    id: 'session-1',
    application_id: APPLICATION_ID,
    storage_path: `${APPLICATION_ID}/b`.concat('b'.repeat(31)) + '.pdf',
    file_name: 'receipt.pdf',
    file_type: 'application/pdf',
    file_size: 2048,
    status: 'pending',
  };
  const matchingRequest = {
    sessionId: session.id,
    applicationId: session.application_id,
    filePath: session.storage_path,
    fileName: session.file_name,
    fileType: session.file_type,
    fileSize: session.file_size,
  };

  // When
  const accepted = validateUploadCompletion(matchingRequest, session);
  const mismatches = [
    { sessionId: 'other-session' },
    { applicationId: '22222222-2222-4222-8222-222222222222' },
    { filePath: 'other/file.pdf' },
    { fileName: 'other.pdf' },
    { fileType: 'image/png' },
    { fileSize: 2049 },
  ].map((override) => validateUploadCompletion(
    { ...matchingRequest, ...override },
    session,
  ));

  // Then
  assert.equal(accepted.valid, true);
  assert.equal(mismatches.every((result) => result.valid === false), true);
});
