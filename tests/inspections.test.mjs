import test from 'node:test';
import assert from 'node:assert/strict';

import {
  INSPECTION_SCHEDULED_STATUS,
  INSPECTION_COMPLETED_STATUS,
  INSPECTION_STATUSES,
  INSPECTION_RESULTS,
  normalizeInspectionStatus,
  normalizeInspectionResult,
  normalizeInspectionRecord,
  getInspectionStatusBadgeClass,
  getResultBadgeClass,
  buildInspectionNotice,
  planSyncActions,
  planLocalPrune,
} from '../js/inspections.js';

test('status constants are the expected application states', () => {
  assert.equal(INSPECTION_SCHEDULED_STATUS, 'inspection_scheduled');
  assert.equal(INSPECTION_COMPLETED_STATUS, 'inspection_completed');
  assert.deepEqual(INSPECTION_STATUSES, ['scheduled', 'in_progress', 'completed', 'cancelled']);
  assert.deepEqual(INSPECTION_RESULTS, ['pass', 'fail']);
});

test('normalizeInspectionRecord keeps the relevant fields and coerces invalid values', () => {
  const record = normalizeInspectionRecord({
    id: 'ins-1', application_id: 'app-1', inspector_id: 'u-1',
    scheduled_at: '2026-12-20T09:00:00+08:00',
    location: 'Purok 2, Narra', notes: 'Bring permit copy.',
    status: 'bogus', result: 'maybe', findings: 'OK',
  });
  assert.equal(record.status, 'scheduled');
  assert.equal(record.result, null);
  assert.equal(record.completed_at, null);
  assert.deepEqual(record, {
    id: 'ins-1',
    application_id: 'app-1',
    inspector_id: 'u-1',
    scheduled_at: '2026-12-20T09:00:00+08:00',
    location: 'Purok 2, Narra',
    notes: 'Bring permit copy.',
    status: 'scheduled',
    result: null,
    findings: 'OK',
    completed_at: null,
    created_at: null,
  });
});

test('normalizeInspectionRecord returns null for non-objects and fills defaults', () => {
  assert.equal(normalizeInspectionRecord(null), null);
  assert.equal(normalizeInspectionRecord('x'), null);
  const record = normalizeInspectionRecord({ id: 'ins-2' });
  assert.equal(record.location, '');
  assert.equal(record.notes, '');
  assert.equal(record.findings, '');
  assert.equal(record.status, 'scheduled');
  assert.equal(record.result, null);
});

test('status and result badge classes use existing css classes', () => {
  assert.equal(getInspectionStatusBadgeClass('scheduled'), 'badge-warning');
  assert.equal(getInspectionStatusBadgeClass('in_progress'), 'badge-revision');
  assert.equal(getInspectionStatusBadgeClass('completed'), 'badge-approved');
  assert.equal(getInspectionStatusBadgeClass('cancelled'), 'badge-rejected');
  assert.equal(getResultBadgeClass('pass'), 'badge-approved');
  assert.equal(getResultBadgeClass('fail'), 'badge-rejected');
  assert.equal(getResultBadgeClass(null), 'badge-pending');
});

test('buildInspectionNotice includes date, location and notes', () => {
  const notice = buildInspectionNotice({ scheduledAt: '2026-12-20T09:00:00+08:00', location: 'Purok 2', notes: 'Bring permit copy.' });
  assert.match(notice, /Purok 2/);
  assert.match(notice, /Bring permit copy\./);
  assert.match(notice, /2026/);
});

test('planSyncActions queues upload and completion only for pending records', () => {
  const base = { local_status: 'pending_sync' };
  assert.deepEqual(planSyncActions({ ...base, files: [{ uploaded: false }] }), ['upload-files', 'complete-inspection']);
  assert.deepEqual(planSyncActions({ ...base, files: [{ uploaded: true }] }), ['complete-inspection']);
  assert.deepEqual(planSyncActions({ ...base, files: [] }), ['complete-inspection']);
  assert.deepEqual(planSyncActions({ ...base, files: [{ uploaded: true }, { uploaded: false }] }), ['upload-files', 'complete-inspection']);
  assert.deepEqual(planSyncActions({ local_status: 'synced' }), []);
  assert.deepEqual(planSyncActions({ local_status: 'conflict', files: [{ uploaded: false }] }), []);
  assert.deepEqual(planSyncActions({ local_status: 'draft' }), []);
  assert.deepEqual(planSyncActions(null), []);
});

test('planLocalPrune drops synced records missing from the server and flags unsent work as conflict', () => {
  const local = [
    { id: 'ins-gone', local_status: 'synced' },            // deleted on server → prune
    { id: 'ins-still', local_status: 'synced' },           // still on server → keep
    { id: 'ins-draft', local_status: 'draft', findings: 'note' },    // unsent work → conflict
    { id: 'ins-pending', local_status: 'pending_sync' },   // unsent work → conflict
    { id: 'ins-conflict', local_status: 'conflict' },      // already flagged → untouched
  ];
  const server = [{ id: 'ins-still' }];
  assert.deepEqual(planLocalPrune(local, server), {
    deleteIds: ['ins-gone'],
    conflictIds: ['ins-draft', 'ins-pending'],
  });
});

test('planLocalPrune handles null or malformed inputs safely', () => {
  assert.deepEqual(planLocalPrune(null, [{ id: 'x' }]), { deleteIds: [], conflictIds: [] });
  assert.deepEqual(planLocalPrune([{ id: 'x', local_status: 'synced' }], null), { deleteIds: ['x'], conflictIds: [] });
  assert.deepEqual(planLocalPrune([{ local_status: 'synced' }], []), { deleteIds: [], conflictIds: [] });
});
