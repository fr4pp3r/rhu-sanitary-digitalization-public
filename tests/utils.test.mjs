import test from 'node:test';
import assert from 'node:assert/strict';

import { toCsv } from '../js/utils.js';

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
