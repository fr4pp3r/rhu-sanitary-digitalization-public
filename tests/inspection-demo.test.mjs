import test from 'node:test';
import assert from 'node:assert/strict';

// Minimal DOM shims for the demo (localStorage) data-access path.
const store = new Map();
globalThis.localStorage = {
  getItem: key => (store.has(key) ? store.get(key) : null),
  setItem: (key, value) => store.set(key, String(value)),
  removeItem: key => store.delete(key),
};
globalThis.window = globalThis;
globalThis.addEventListener = () => {};

const { scheduleInspection, updateInspection, completeInspection } = await import('../js/db.js');

function seedApplication() {
  const app = {
    id: 'app-reassign-1',
    reference_number: 'RHU-RSGN-1',
    applicant_name: 'A. Test',
    contact_info: '0917',
    application_type: 'sanitary_permit_new',
    status: 'pending',
    created_at: new Date().toISOString(),
    uploaded_files: [],
    files: [],
    feedback: [],
    seminars: [],
  };
  store.set('rhu_applications', JSON.stringify([app]));
  return app;
}

// Admin reassigning the inspector must make the OLD inspector's offline
// completion surface as a conflict, not silently complete the application.
test('offline completion conflicts when the inspector was reassigned', async () => {
  const app = seedApplication();
  const scheduled = await scheduleInspection(app.id, { inspector_id: 'demo-inspector', scheduled_at: '2026-12-22T09:00:00+08:00' });

  // Admin reassigns to another inspector (status stays 'scheduled').
  await updateInspection(scheduled.data.id, { inspector_id: 'demo-inspector-2' });

  // The original inspector's local snapshot still names the old inspector.
  const done = await completeInspection(scheduled.data, { result: 'pass', findings: 'x' });
  assert.equal(done.conflict, true, 'reassigned-away inspector must not complete the inspection');
});
