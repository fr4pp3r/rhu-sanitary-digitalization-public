import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { projectApplicationStatus } = require('../api/_lib/status.js');

const application = { id: 'a-1', reference_number: 'RHU-1', applicant_name: 'A', application_type: 't', status: 'approved', created_at: 'd', updated_at: 'd' };

const permitRow = {
  id: 'f-1',
  application_id: 'a-1',
  file_name: 'permit.pdf',
  file_type: 'application/pdf',
  file_size: 1024,
  storage_path: 'a-1/abc.pdf',
  created_at: '2026-12-22T00:00:00Z',
};

test('status projection includes the permit document with its signed url', () => {
  const out = projectApplicationStatus({
    application,
    permitDocument: permitRow,
  }, new Map([['f-1', 'https://signed.example/permit.pdf']]));

  assert.equal(out.permit_document.id, 'f-1');
  assert.equal(out.permit_document.file_name, 'permit.pdf');
  assert.equal(out.permit_document.file_url, 'https://signed.example/permit.pdf');
  assert.equal(out.permit_document.file_size, 1024);
  assert.ok(!('storage_path' in out.permit_document));
});

test('status projection without a permit document yields null', () => {
  const out = projectApplicationStatus({ application });
  assert.equal(out.permit_document, null);
});

test('a permit document belonging to another application is ignored', () => {
  const out = projectApplicationStatus({
    application,
    permitDocument: { ...permitRow, application_id: 'a-2' },
  }, new Map([['f-1', 'https://signed.example/permit.pdf']]));
  assert.equal(out.permit_document, null);
});

test('permit document without a signed url maps to null file_url', () => {
  const out = projectApplicationStatus({ application, permitDocument: permitRow });
  assert.equal(out.permit_document.file_url, null);
});
