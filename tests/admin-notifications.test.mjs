import test from 'node:test';
import assert from 'node:assert/strict';
import { describeLogEvent, computeUnread, formatBadgeCount } from '../js/admin-notifications.js';

const log = (over = {}) => ({
  id: 'l1', actor_type: 'applicant', actor_identifier: 'Juan',
  reference_number: 'SP-20261228-AAA111', action: 'Submitted application',
  details: { application_id: 'app-1', application_type: 'sanitary_permit_new' },
  created_at: '2026-12-28T10:00:00Z', ...over,
});

test('maps each notifying action to its tab and description', () => {
  const ev = describeLogEvent(log());
  assert.equal(ev.tab, 'applications');
  assert.match(ev.text, /Juan/);
  assert.equal(describeLogEvent(log({ action: 'Uploaded payment receipt', details: {} })).tab, 'applications');
  assert.equal(describeLogEvent(log({ action: 'Uploaded additional document', details: {} })).tab, 'applications');
  assert.equal(describeLogEvent(log({ action: 'Completed inspection', details: { result: 'pass' } })).tab, 'inspections');
  assert.equal(describeLogEvent(log({ action: 'Uploaded inspection photo', details: {} })).tab, 'inspections');
  assert.equal(describeLogEvent(log({ action: 'Submitted report or complaint', details: {} })).tab, 'reports');
});

test('completed inspection description shows the result', () => {
  assert.match(describeLogEvent(log({ action: 'Completed inspection', details: { result: 'fail' } })).text, /FAILED/);
  assert.match(describeLogEvent(log({ action: 'Completed inspection', details: { result: 'pass' } })).text, /PASSED/);
});

test('ignores non-notifying and malformed rows', () => {
  assert.equal(describeLogEvent(log({ action: 'Updated application status to approved' })), null);
  assert.equal(describeLogEvent(log({ action: 'Uploaded permit document' })), null);
  assert.equal(describeLogEvent(log({ action: 'Created announcement' })), null);
  assert.equal(describeLogEvent(log({ details: null })), null);
  assert.equal(describeLogEvent(null), null);
});

test('application events deep-link to review when application_id exists', () => {
  assert.equal(describeLogEvent(log()).href, 'review.html?id=app-1');
  assert.equal(describeLogEvent(log({ details: {} })).href, 'applications.html');
  assert.equal(describeLogEvent(log({ action: 'Submitted report or complaint', details: {} })).href, 'reports.html');
});

test('computeUnread counts only events newer than the tab timestamp', () => {
  const rows = [
    log({ id: 'a', created_at: '2026-12-28T10:00:00Z' }),
    log({ id: 'b', action: 'Completed inspection', details: { result: 'fail' }, created_at: '2026-12-28T11:00:00Z' }),
    log({ id: 'c', action: 'Submitted report or complaint', details: {}, created_at: '2026-12-28T09:00:00Z' }),
  ];
  const seen = { reports: Date.parse('2026-12-28T09:30:00Z') };
  const { counts, items } = computeUnread(rows, seen);
  assert.deepEqual(counts, { applications: 1, inspections: 1, reports: 0 });
  assert.deepEqual(items.map(i => i.id), ['a', 'b']);
});

test('completed inspection falls back to details.reference_number when the column is empty', () => {
  const row = log({ reference_number: null, action: 'Completed inspection', details: { reference_number: 'SP-20261228-AAA111', result: 'pass' } });
  assert.match(describeLogEvent(row).text, /for SP-20261228-AAA111 — PASSED/);
});

test('completed inspection without any reference renders a clean label', () => {
  const row = log({ reference_number: null, action: 'Completed inspection', details: { result: 'fail' } });
  assert.equal(describeLogEvent(row).text, 'Inspection completed — FAILED');
});

test('badge counts cap at 9+', () => {
  assert.equal(formatBadgeCount(3), '3');
  assert.equal(formatBadgeCount(9), '9');
  assert.equal(formatBadgeCount(10), '9+');
});
