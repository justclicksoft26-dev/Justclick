import test from 'node:test';
import assert from 'node:assert/strict';
import { SWEEP_AT, sweepDue } from './online-posting.js';

test('sweepDue: only after 14:10 and only once a day', () => {
  assert.equal(sweepDue(SWEEP_AT - 1, '2026-12-01', null), false);
  assert.equal(sweepDue(SWEEP_AT, '2026-12-01', null), true);
  assert.equal(sweepDue(23 * 60, '2026-12-01', '2026-11-30'), true);
  assert.equal(sweepDue(15 * 60, '2026-12-01', '2026-12-01'), false);
});
