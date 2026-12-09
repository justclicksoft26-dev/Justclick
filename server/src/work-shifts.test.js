import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SHIFTS, typeOfMode, validateShift } from './work-shifts.js';
import { windows } from './checkin/slots.js';
import { sweepAt, SWEEP_AT } from './online-posting.js';

const m = (h, min = 0) => h * 60 + min;

test('validateShift: defaults are valid, bad times and reversed windows are refused', () => {
  for (const s of Object.values(DEFAULT_SHIFTS)) assert.deepEqual(validateShift(s).errors, {});
  assert.ok(validateShift({ ...DEFAULT_SHIFTS.ONLINE, start: '7:30' }).errors.start);
  assert.ok(validateShift({ ...DEFAULT_SHIFTS.ONLINE, end: '07:00' }).errors.end);
  assert.ok(validateShift({ ...DEFAULT_SHIFTS.ONLINE, inTo: '05:00' }).errors.inTo);
  assert.ok(validateShift({ ...DEFAULT_SHIFTS.ONLINE, outTo: '12:00' }).errors.outTo);
  assert.ok(validateShift({ ...DEFAULT_SHIFTS.ONLINE, start: '05:00' }).errors.start); // before check-in opens
});

test('WORK_MODE 1 is online, anything else on-site', () => {
  assert.equal(typeOfMode(1), 'ONLINE');
  assert.equal(typeOfMode(0), 'ONSITE');
  assert.equal(typeOfMode(null), 'ONSITE');
});

test('check-in windows follow the shift of the employee type', () => {
  const online = DEFAULT_SHIFTS.ONLINE; // in 06:00-13:00, out 13:00-14:00
  assert.deepEqual(windows(online, m(5, 59)), { checkIn: false, checkOut: false, beforeIn: true, dayClosed: false });
  assert.equal(windows(online, m(6)).checkIn, true);
  assert.equal(windows(online, m(13)).checkIn, false);
  assert.equal(windows(online, m(13)).checkOut, true);
  assert.equal(windows(online, m(14)).dayClosed, true);
  const onsite = DEFAULT_SHIFTS.ONSITE; // in 05:00-13:00
  assert.equal(windows(onsite, m(5, 30)).checkIn, true);
  assert.equal(windows(online, m(5, 30)).checkIn, false);
});

test('the daily online sweep runs 10 minutes after the online check-out closes', () => {
  assert.equal(sweepAt(DEFAULT_SHIFTS.ONLINE), SWEEP_AT);
  assert.equal(sweepAt({ ...DEFAULT_SHIFTS.ONLINE, outTo: '15:00' }), m(15, 10));
});
