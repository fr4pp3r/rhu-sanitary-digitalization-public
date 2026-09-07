import test from 'node:test';
import assert from 'node:assert/strict';

import { submitReportComplaint, fetchReportComplaints } from '../js/db.js';

test('submitReportComplaint stores a report in localStorage mode', async () => {
  const original = globalThis.localStorage;
  const store = new Map();

  globalThis.localStorage = {
    getItem(key) { return store.has(key) ? store.get(key) : null; },
    setItem(key, value) { store.set(key, String(value)); },
    removeItem(key) { store.delete(key); },
    clear() { store.clear(); },
  };

  try {
    const result = await submitReportComplaint({
      reporter_name: 'Maria Dela Cruz',
      contact_info: '09123456789',
      complaint_type: 'report',
      subject: 'Water quality issue',
      details: 'The water in Barangay 3 tastes different after the rain.',
    });

    assert.equal(result.error, null);
    assert.ok(result.data);
    assert.equal(result.data.reporter_name, 'Maria Dela Cruz');
    assert.equal(result.data.complaint_type, 'report');
    assert.ok(result.data.reference_number || result.data.id);

    const list = await fetchReportComplaints();
    assert.equal(list.error, null);
    assert.equal(list.data.length, 1);
    assert.equal(list.data[0].subject, 'Water quality issue');
  } finally {
    if (original) {
      globalThis.localStorage = original;
    } else {
      delete globalThis.localStorage;
    }
  }
});
