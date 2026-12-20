import test from 'node:test';
import assert from 'node:assert/strict';
import { selectOriginalsToDelete, DEFAULT_RETENTION_DAYS, DEFAULT_RECENT_CAP_BYTES } from '../worker/retentionPolicy.js';

test('defaults to 30 days retention and 5 GB cap', () => {
  assert.equal(DEFAULT_RETENTION_DAYS, 30);
  assert.equal(DEFAULT_RECENT_CAP_BYTES, 5 * 1024 * 1024 * 1024);
});

test('selectOriginalsToDelete keeps 30d within cap, deletes oldest confirmed over cap, and never deletes unconfirmed', () => {
  const now = 1_700_000_000_000;
  const day = 24 * 60 * 60 * 1000;

  const items = [
    // Unconfirmed: must NEVER be deleted even if huge and old
    { id: 'unconfirmed', r2Key: 'u.vlt2', confirmedOnHost: false, confirmedAt: now - 90 * day, sizeBytes: 10_000 },
    // Confirmed > 30 days ago: must be deleted
    { id: 'expired', r2Key: 'exp.vlt2', confirmedOnHost: true, confirmedAt: now - 31 * day, sizeBytes: 100 },
    // Confirmed within 30 days, oldest
    { id: 'old-confirmed', r2Key: 'old.vlt2', confirmedOnHost: true, confirmedAt: now - 5 * day, sizeBytes: 600 },
    // Confirmed within 30 days, newest
    { id: 'new-confirmed', r2Key: 'new.vlt2', confirmedOnHost: true, confirmedAt: now - 1 * day, sizeBytes: 600 },
  ];

  // Cap = 1000 bytes -> 'expired' deleted by age; 'old-confirmed' deleted to stay <= 1000; 'new-confirmed' kept
  const { toDelete, remainingBytes } = selectOriginalsToDelete(items, {
    capBytes: 1000,
    retentionDays: 30,
    nowMs: now,
  });

  assert.deepEqual(
    toDelete.map((i) => i.id),
    ['expired', 'old-confirmed']
  );
  assert.equal(remainingBytes, 600);
});
