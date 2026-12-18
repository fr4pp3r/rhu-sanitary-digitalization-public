import test from 'node:test';
import assert from 'node:assert/strict';

import { toCsv, isLocationField, formatCoords } from '../js/utils.js';

test('toCsv joins rows with CRLF and leaves plain cells unquoted', () => {
  assert.equal(
    toCsv([['Category', 'Count'], ['Total Applications', 12]]),
    'Category,Count\r\nTotal Applications,12',
  );
});

test('toCsv quotes cells containing commas, quotes or newlines', () => {
  assert.equal(toCsv([['a,comma']]), '"a,comma"');
  assert.equal(toCsv([['say "hi"']]), '"say ""hi"""');
  assert.equal(toCsv([['line1\nline2']]), '"line1\nline2"');
  assert.equal(toCsv([['line1\r\nline2']]), '"line1\r\nline2"');
});

test('toCsv coerces numbers and renders null/undefined as empty cells', () => {
  assert.equal(toCsv([[1, 2.5], [null, undefined]]), '1,2.5\r\n,');
});

test('isLocationField matches location and address field names and explicit location type', () => {
  assert.equal(isLocationField({ name: 'location', type: 'text' }), true);
  assert.equal(isLocationField({ name: 'source_location', type: 'text' }), true);
  assert.equal(isLocationField({ name: 'business_address', type: 'text' }), true);
  assert.equal(isLocationField({ name: 'work_address', type: 'text' }), true);
  assert.equal(isLocationField({ name: 'origin', type: 'text' }), true);
  assert.equal(isLocationField({ name: 'destination', type: 'text' }), true);
  assert.equal(isLocationField({ name: 'exhumation_site', type: 'text' }), true);
  assert.equal(isLocationField({ name: 'site_map', type: 'location' }), true);
  assert.equal(isLocationField({ name: 'business_name', type: 'text' }), false);
  assert.equal(isLocationField({ name: 'target_date', type: 'date' }), false);
  assert.equal(isLocationField({ name: 'deceased_name', type: 'text' }), false);
  assert.equal(isLocationField(null), false);
});

test('formatCoords renders lat,lng with 6 decimals', () => {
  assert.equal(formatCoords(9.2671234, 118.36), '9.267123, 118.360000');
  assert.equal(formatCoords('9.5', '121.1234567'), '9.500000, 121.123457');
});
