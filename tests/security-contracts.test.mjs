import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  getApplicantContact,
  getBearerToken,
  resolveApplicationAccess,
} = require('../api/_lib/auth.js');
const { projectApplicationStatus } = require('../api/_lib/status.js');
const {
  createUploadPath,
  validateUploadCompletion,
} = require('../api/_lib/uploads.js');

const APPLICATION_ID = '11111111-1111-4111-8111-111111111111';

test('applicant contact lookup returns contact from header', () => {
  // Given
  const req = {
    headers: {
      'x-application-contact': '09171234567',
    },
  };

  // When
  const contact = getApplicantContact(req);

  // Then
  assert.equal(contact, '09171234567');
});

test('applicant contact is empty when header missing', () => {
  // Given
  const req = { headers: {} };

  // When
  const contact = getApplicantContact(req);

  // Then
  assert.equal(contact, '');
});

test('application access resolves staff, applicant via contact/email, and legacy access', () => {
  // Given
  const application = {
    id: APPLICATION_ID,
    contact_info: '09171234567',
    email: 'test@example.com',
  };

  // When - staff user
  const staff = resolveApplicationAccess(application, {
    staffUser: { id: 'staff-1', active: true },
    applicantContact: 'wrong-contact',
  });

  // When - applicant with matching contact
  const applicantContact = resolveApplicationAccess(application, {
    staffUser: null,
    applicantContact: '09171234567',
  });

  // When - applicant with matching email
  const applicantEmail = resolveApplicationAccess(application, {
    staffUser: null,
    applicantContact: 'test@example.com',
  });

  // When - wrong contact
  const wrongContact = resolveApplicationAccess(application, {
    staffUser: null,
    applicantContact: 'wrong-contact',
  });

  // When - no contact provided (now requires contact)
  const noContact = resolveApplicationAccess(
    { id: APPLICATION_ID, contact_info: '', email: '' },
    { staffUser: null, applicantContact: '' },
  );

  // Then
  assert.equal(staff, 'staff');
  assert.equal(applicantContact, 'applicant');
  assert.equal(applicantEmail, 'applicant');
  assert.equal(wrongContact, null);
  assert.equal(noContact, null);
});

test('status projection returns only authorized application data and signed files', () => {
  // Given
  const application = {
    id: APPLICATION_ID,
    reference_number: 'SP-20260925-ABC123',
    applicant_name: 'Maria Dela Cruz',
    contact_info: '09171234567',
    email: 'test@example.com',
    application_type: 'health_card_non_food_handlers_green',
    fee_amount: 130,
    fee_category: null,
    status: 'pending',
    created_at: '2026-09-25T00:00:00.000Z',
    updated_at: '2026-09-25T00:00:00.000Z',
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

  // When
  const ok = validateUploadCompletion({
    sessionId: 'session-1',
    applicationId: APPLICATION_ID,
    filePath: `${APPLICATION_ID}/b`.concat('b'.repeat(31)) + '.pdf',
    fileName: 'receipt.pdf',
    fileType: 'application/pdf',
    fileSize: 2048,
  }, session);

  // Then
  assert.equal(ok.valid, true);

  // Mismatch
  assert.equal(validateUploadCompletion({ ...session, sessionId: 'different' }, session).valid, false);
  assert.equal(validateUploadCompletion({ ...session, applicationId: 'other' }, session).valid, false);
  assert.equal(validateUploadCompletion({ ...session, fileSize: 999 }, session).valid, false);
});