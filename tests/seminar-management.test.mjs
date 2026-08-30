import test from 'node:test';
import assert from 'node:assert/strict';

import {
  getAttendanceBadgeClass,
  summarizeAttendance,
  buildSeminarAttendanceMessage,
} from '../js/seminars.js';

test('attendance status mapping returns the expected badge class', () => {
  assert.equal(getAttendanceBadgeClass('present'), 'badge-approved');
  assert.equal(getAttendanceBadgeClass('absent'), 'badge-rejected');
  assert.equal(getAttendanceBadgeClass('pending'), 'badge-warning');
});

test('attendance summary counts each attendance status correctly', () => {
  const summary = summarizeAttendance([
    { attendance_status: 'present' },
    { attendance_status: 'present' },
    { attendance_status: 'absent' },
    { attendance_status: 'pending' },
  ]);

  assert.equal(summary.present, 2);
  assert.equal(summary.absent, 1);
  assert.equal(summary.pending, 1);
  assert.equal(summary.total, 4);
});

test('attendance messaging tells the admin what needs action next', () => {
  const message = buildSeminarAttendanceMessage([
    { attendance_status: 'present' },
    { attendance_status: 'pending' },
  ]);

  assert.match(message, /1 pending/);
  assert.match(message, /1 present/);
});
