import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSlots, queueCompare } from '../src/clinicRules.js';

test('reserved numbers: Arabic commas, Arabic digits, sorted, unique, 1–500', () => {
  assert.deepEqual(parseSlots('9، 3, 6 ٦ 12'), [3, 6, 9, 12]);
  assert.deepEqual(parseSlots('0, 501, 15'), [15]);
  assert.deepEqual(parseSlots(''), []);
  assert.equal(parseSlots(Array.from({ length: 40 }, (_, i) => i + 1).join(',')).length, 30);
});

test('with reserved numbers the line goes by number, priority first', () => {
  const row = (id, number, created_at, priority = false) => ({ id, number, created_at, priority });
  const rows = [
    row('a', '6', '2026-12-02T07:00:00Z'),
    row('b', '1', '2026-12-02T08:00:00Z'),
    row('c', '9', '2026-12-02T09:00:00Z', true),
  ];
  assert.deepEqual(
    [...rows].sort((x, y) => queueCompare(x, y, true)).map((r) => r.number),
    ['9', '1', '6'],
  );
  assert.deepEqual(
    [...rows].sort((x, y) => queueCompare(x, y)).map((r) => r.number),
    ['9', '6', '1'],
  );
});
