import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const signHandler = require('../api/uploads/sign.js');
const { classifyUploadEvent, buildUploadLogRow } = require('../api/uploads/complete.js');

const APPLICATION_ID = '11111111-1111-4111-8111-111111111111';

function makeRes() {
  const res = { statusCode: 0, body: null, headers: {} };
  res.status = code => { res.statusCode = code; return res; };
  res.json = payload => { res.body = payload; return res; };
  res.setHeader = (key, value) => { res.headers[key] = value; };
  return res;
}

// The handler must survive a valid POST even when Supabase env vars are absent:
// validation runs before the client is built, so a bad inspectionId is a 400 and
// a valid one falls through to the service-unavailable 500 — never a crash.
test('sign handler validates inspectionId without crashing', async () => {
  const res1 = makeRes();
  const res2 = makeRes();
  await signHandler(
    { method: 'POST', body: { applicationId: APPLICATION_ID, fileName: 'photo.jpg', fileType: 'image/jpeg', fileSize: 10, inspectionId: 'not-a-uuid' } },
    res1,
  );
  assert.equal(res1.statusCode, 400);
  assert.equal(res1.body.error.message, 'Invalid upload metadata.');

  await signHandler(
    { method: 'POST', body: { applicationId: APPLICATION_ID, fileName: 'photo.jpg', fileType: 'image/jpeg', fileSize: 10, inspectionId: '22222222-2222-4222-8222-222222222222' } },
    res2,
  );
  assert.equal(res2.statusCode, 500); // unconfigured storage in this environment
  assert.ok(res2.body.error);
});

test('applicant receipt upload classifies as payment receipt notification', () => {
  assert.deepEqual(
    classifyUploadEvent({ isStaff: false, inspectionId: null, fileName: 'SP-20261228-AAA111-receipt-1767890123456.pdf' }),
    { action: 'Uploaded payment receipt', actor_type: 'applicant' });
});

test('applicant requirement upload classifies as additional document', () => {
  assert.deepEqual(
    classifyUploadEvent({ isStaff: false, inspectionId: null, fileName: 'SP-20261228-AAA111-valid-id-1767890123456.jpg' }),
    { action: 'Uploaded additional document', actor_type: 'applicant' });
});

test('inspector photo upload classifies as inspection photo', () => {
  assert.deepEqual(
    classifyUploadEvent({ isStaff: true, inspectionId: 'insp-1', fileName: 'SP-20261228-AAA111-site-photo-1767890123456.jpg' }),
    { action: 'Uploaded inspection photo', actor_type: 'inspector' });
});

test('staff permit upload is never a notification action', () => {
  const cls = classifyUploadEvent({ isStaff: true, inspectionId: null, fileName: 'SP-20261228-AAA111-permit-1767890123456.pdf' });
  assert.equal(cls.action, 'Uploaded permit document');
  assert.equal(cls.actor_type, 'admin');
});

test('upload log row carries the inspection photo event from the session row', () => {
  const row = buildUploadLogRow(
    { access: 'staff', staffUser: { email: 'inspector@rhu.gov' } },
    { application_id: 'app-1', inspection_id: 'insp-1', file_name: 'SP-20261228-AAA111-site-photo-1767890123456.jpg' },
    { reference_number: 'SP-20261228-AAA111', contact_info: '0917' },
  );
  assert.equal(row.action, 'Uploaded inspection photo');
  assert.equal(row.actor_type, 'inspector');
  assert.equal(row.actor_identifier, 'inspector@rhu.gov');
  assert.equal(row.reference_number, 'SP-20261228-AAA111');
  assert.deepEqual(row.details, { application_id: 'app-1', file_name: 'SP-20261228-AAA111-site-photo-1767890123456.jpg' });
});

test('applicant receipt log row uses the application contact as actor', () => {
  const row = buildUploadLogRow(
    { access: 'applicant', staffUser: null },
    { application_id: 'app-1', inspection_id: null, file_name: 'SP-20261228-AAA111-receipt-1767890123456.pdf' },
    { reference_number: 'SP-20261228-AAA111', contact_info: '09171234567' },
  );
  assert.equal(row.action, 'Uploaded payment receipt');
  assert.equal(row.actor_type, 'applicant');
  assert.equal(row.actor_identifier, '09171234567');
});
