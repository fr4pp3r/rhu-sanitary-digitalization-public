import test from 'node:test';
import assert from 'node:assert/strict';

import { createAnnouncement, fetchAnnouncements, deleteAnnouncement } from '../js/db.js';

test('announcements demo mode: create, validation, newest-first list, delete', async () => {
  const original = globalThis.localStorage;
  const store = new Map();

  globalThis.localStorage = {
    getItem(key) { return store.has(key) ? store.get(key) : null; },
    setItem(key, value) { store.set(key, String(value)); },
    removeItem(key) { store.delete(key); },
    clear() { store.clear(); },
  };

  try {
    const blank = await createAnnouncement({ title: '   ', body: '' });
    assert.notEqual(blank.error, null);
    assert.equal(blank.data, null);

    const first = await createAnnouncement({ title: 'Office closed', body: 'Closed on December 25.' });
    assert.equal(first.error, null);
    assert.ok(first.data.id);
    assert.equal(first.data.title, 'Office closed');

    // ensure ordering is deterministic even for same-second inserts
    const second = await createAnnouncement({ title: 'Water interruption', body: 'Maintenance on Monday.' });
    assert.equal(second.error, null);

    const list = await fetchAnnouncements();
    assert.equal(list.error, null);
    assert.equal(list.data.length, 2);
    assert.equal(list.data[0].title, 'Water interruption');

    const limited = await fetchAnnouncements({ limit: 1 });
    assert.equal(limited.data.length, 1);
    assert.equal(limited.data[0].title, 'Water interruption');

    const removed = await deleteAnnouncement(first.data.id);
    assert.equal(removed.error, null);
    assert.equal(removed.data.title, 'Office closed');

    const missing = await deleteAnnouncement(first.data.id);
    assert.notEqual(missing.error, null);

    const after = await fetchAnnouncements();
    assert.equal(after.data.length, 1);
    assert.equal(after.data[0].title, 'Water interruption');
  } finally {
    if (original) {
      globalThis.localStorage = original;
    } else {
      delete globalThis.localStorage;
    }
  }
});
