import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { projectApplicationStatus } = require('../api/_lib/status.js');

const application = { id: 'a-1', reference_number: 'RHU-1', applicant_name: 'A', application_type: 't', status: 'inspection_scheduled', created_at: 'd', updated_at: 'd' };

test('status projection includes inspections and inspection_details', () => {
  const out = projectApplicationStatus({
    application,
    inspections: [{ id: 'i-1', application_id: 'a-1', scheduled_at: '2026-12-20T09:00:00Z', location: 'Purok 2', notes: '', status: 'scheduled', result: null, findings: '' }],
  });
  assert.equal(out.inspections.length, 1);
  assert.equal(out.inspection_details.scheduled_at, '2026-12-20T09:00:00Z');
  assert.equal(out.inspection, out.inspection_details);
  assert.deepEqual(Object.keys(out.inspections[0]).sort(), ['findings', 'id', 'location', 'notes', 'result', 'scheduled_at', 'status']);
});

test('status projection without inspections yields empty list and null details', () => {
  const out = projectApplicationStatus({ application });
  assert.deepEqual(out.inspections, []);
  assert.equal(out.inspection_details, null);
});
