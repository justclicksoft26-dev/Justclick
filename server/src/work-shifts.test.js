import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SHIFTS, typeOfMode, validateShift } from './work-shifts.js';
import { sweepAt, SWEEP_AT } from './online-posting.js';

const m = (h, min = 0) => h * 60 + min;

test('validateShift: all times are required and the end is after the start', () => {
  for (const s of Object.values(DEFAULT_SHIFTS)) assert.deepEqual(validateShift(s).errors, {});
  assert.equal(validateShift({ start: '07:30', end: '14:00' }).errors.inFrom, 'إمكانية الحضور مطلوبة');
  assert.equal(validateShift({ start: '07:30', end: '14:00' }).errors.outFrom, 'إمكانية الانصراف مطلوبة');
  assert.equal(validateShift({ start: '', end: '14:00' }).errors.start, 'وقت الحضور مطلوب');
  assert.equal(validateShift({ start: '07:30' }).errors.end, 'وقت الانصراف مطلوب');
  assert.equal(validateShift({ start: '06:00', end: '05:00' }).errors.end, 'وقت الانصراف لازم يكون بعد وقت الحضور');
  assert.ok(validateShift({ ...DEFAULT_SHIFTS.ONLINE, start: '7:30' }).errors.start);
});

test('WORK_MODE 1 is online, anything else on-site', () => {
  assert.equal(typeOfMode(1), 'ONLINE');
  assert.equal(typeOfMode(0), 'ONSITE');
  assert.equal(typeOfMode(null), 'ONSITE');
});

test('the daily online sweep runs 10 minutes after the online shift ends', () => {
  assert.equal(sweepAt(DEFAULT_SHIFTS.ONLINE), SWEEP_AT);
  assert.equal(sweepAt({ ...DEFAULT_SHIFTS.ONLINE, end: '15:00' }), m(15, 10));
});
