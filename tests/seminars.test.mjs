import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SEMINAR_STATUS,
  isSeminarRequired,
  getSeminarLabel,
  buildSeminarNotice,
  canApplicationAttendSeminar,
  getRequiredSeminarTypes,
  normalizeSeminarRecord,
} from '../js/seminars.js';

test('yellow and green card applications require a seminar', () => {
  assert.equal(isSeminarRequired('health_card_food_handlers_yellow'), true);
  assert.equal(isSeminarRequired('health_card_non_food_handlers_green'), true);
  assert.equal(isSeminarRequired('other_service'), false);
});

test('seminar notice uses the correct label and date format', () => {
  const notice = buildSeminarNotice({
    applicationType: 'health_card_food_handlers_yellow',
    seminarType: 'food_handlers_training',
    scheduledAt: '2026-09-10T10:00:00+08:00',
    location: 'Narra MHO Training Hall',
    notes: 'Bring valid ID.',
  });

  assert.match(notice, /Food Handlers Training Seminar/);
  assert.match(notice, /Narra MHO Training Hall/);
  assert.match(notice, /Bring valid ID\./);
});

test('seminar record normalization keeps the relevant fields', () => {
  const record = normalizeSeminarRecord({
    id: 'abc',
    application_id: 'app-1',
    seminar_type: 'hiv_seminar',
    scheduled_at: '2026-09-11T14:00:00+08:00',
    location: 'Conference Room',
    notes: 'Bring your attendance slip.',
    status: 'scheduled',
  });

  assert.deepEqual(record, {
    id: 'abc',
    application_id: 'app-1',
    seminar_type: 'hiv_seminar',
    scheduled_at: '2026-09-11T14:00:00+08:00',
    location: 'Conference Room',
    notes: 'Bring your attendance slip.',
    status: 'scheduled',
  });
});

test('seminar status constant is the expected application state', () => {
  assert.equal(SEMINAR_STATUS, 'seminar_scheduled');
  assert.equal(getSeminarLabel('health_card_non_food_handlers_green', 'hiv_seminar'), 'HIV Seminar');
});

test('seminar eligibility rules match yellow and green card requirements', () => {
  assert.deepEqual(getRequiredSeminarTypes('health_card_food_handlers_yellow'), ['food_handlers_training', 'hiv_seminar']);
  assert.deepEqual(getRequiredSeminarTypes('health_card_non_food_handlers_green'), ['hiv_seminar']);

  assert.equal(canApplicationAttendSeminar('health_card_food_handlers_yellow', 'food_handlers_training'), true);
  assert.equal(canApplicationAttendSeminar('health_card_food_handlers_yellow', 'hiv_seminar'), true);
  assert.equal(canApplicationAttendSeminar('health_card_non_food_handlers_green', 'food_handlers_training'), false);
  assert.equal(canApplicationAttendSeminar('health_card_non_food_handlers_green', 'hiv_seminar'), true);
  assert.equal(canApplicationAttendSeminar('other_service', 'hiv_seminar'), false);
});
