import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRows, classifyDay, STATUS } from './web-attendance.js';

test('classifyDay follows the regulation', () => {
  assert.equal(classifyDay('07:30', '13:50').status, STATUS.ON_TIME);
  assert.equal(classifyDay('07:44', null).status, STATUS.ON_TIME);
  assert.equal(classifyDay('07:45', '13:45').status, STATUS.LATE_QUARTER);
  assert.equal(classifyDay('07:59', null).status, STATUS.LATE_QUARTER);
  assert.equal(classifyDay('08:00', '13:50').status, STATUS.LATE_HALF);
  assert.equal(classifyDay('10:12', null).status, STATUS.LATE_HALF);
  assert.equal(classifyDay(null, null).status, STATUS.ABSENT);
});

const L = (email, date, type, iso) => ({ email, date, type, recordedAt: new Date(iso) });

test('buildRows: absence, weekend, registration date and open day', () => {
  const emps = [
    { email: 'a@x', name: 'A', firstDate: '2026-11-08' },
    { email: 'b@x', name: 'B', firstDate: '2026-11-08' },
    { email: 'c@x', name: 'C', firstDate: '2026-11-12' },
  ];
  // Riyadh = UTC+3
  const logs = [
    L('a@x', '2026-11-09', 'check_in', '2026-11-09T04:35:00Z'), // 07:35
    L('a@x', '2026-11-09', 'check_out', '2026-11-09T10:46:00Z'), // 13:46
    L('b@x', '2026-11-09', 'check_in', '2026-11-09T04:50:00Z'), // 07:50, no check-out
    L('a@x', '2026-11-10', 'check_in', '2026-11-10T05:10:00Z'), // 08:10
    L('a@x', '2026-11-10', 'check_out', '2026-11-10T10:50:00Z'),
  ];
  const now = { date: '2026-11-12', time: '10:00', minutes: 600 };
  const rows = buildRows(emps, logs, '2026-11-08', '2026-11-14', now);
  const get = (email, date) => rows.find((r) => r.email === email && r.date === date);

  assert.equal(get('a@x', '2026-11-09').status, STATUS.ON_TIME);
  assert.equal(get('a@x', '2026-11-09').checkOut, '13:46');
  assert.equal(get('b@x', '2026-11-09').status, STATUS.LATE_QUARTER);
  assert.equal(get('b@x', '2026-11-09').note, 'لم يبصم الانصراف');
  assert.equal(get('a@x', '2026-11-10').status, STATUS.LATE_HALF);
  assert.equal(get('b@x', '2026-11-10').status, STATUS.ABSENT); // nothing at all
  assert.equal(get('a@x', '2026-11-11').status, STATUS.ABSENT);
  assert.equal(get('c@x', '2026-11-10'), undefined); // before he was registered
  assert.equal(get('a@x', '2026-11-13'), undefined); // Friday
  assert.equal(get('a@x', '2026-11-14'), undefined); // Saturday / future
  assert.equal(get('a@x', '2026-11-12'), undefined); // today, 10:00 - day still open
  const later = buildRows(emps, logs, '2026-11-12', '2026-11-12', { date: '2026-11-12', time: '14:05', minutes: 845 });
  assert.equal(later.find((r) => r.email === 'a@x').status, STATUS.ABSENT); // day closed, nothing recorded
});

test('buildRows: official holiday is never absence, penalties start on 2026-11-30 and match on-site tiers', () => {
  const emps = [{ email: 'a@x', name: 'A', firstDate: '2026-11-01' }, { email: 'b@x', name: 'B', firstDate: '2026-11-01' }];
  const at = (date, hhmm) => L('a@x', date, 'check_in', `${date}T${String(Number(hhmm.slice(0, 2)) - 3).padStart(2, '0')}:${hhmm.slice(3)}:00Z`);
  const logs = [
    at('2026-11-19', '09:30'), // before the holiday and the start date: no penalty
    at('2026-11-25', '09:30'), // punched on the holiday
    at('2026-11-30', '07:50'), // 20 min: first tier, 1st
    at('2026-12-01', '07:50'), // 2nd
    at('2026-12-02', '07:50'), // 3rd -> half day
    at('2026-12-03', '08:10'), // 40 min -> quarter
    at('2026-12-06', '09:15'), // 105 min -> full day
    at('2026-12-07', '07:44'), // within grace
  ];
  const now = { date: '2026-12-08', time: '10:00', minutes: 600 };
  const holidays = [{ from: '2026-11-22', to: '2026-11-29' }];
  const rows = buildRows(emps, logs, '2026-11-19', '2026-12-08', now, { holidays });
  const get = (email, date) => rows.find((r) => r.email === email && r.date === date);
  assert.equal(get('b@x', '2026-11-23'), undefined); // holiday, nothing punched: not absent
  assert.equal(get('b@x', '2026-11-26'), undefined);
  assert.equal(get('a@x', '2026-11-25').status, 'عطلة رسمية');
  assert.equal(get('a@x', '2026-11-25').deductionDays, 0);
  assert.equal(get('a@x', '2026-11-19').deductionDays, 0);
  assert.equal(get('a@x', '2026-11-19').status, STATUS.LATE_HALF); // old classification untouched
  assert.equal(get('b@x', '2026-11-30').status, STATUS.ABSENT); // absence after the holiday still counts
  assert.equal(get('a@x', '2026-11-30').deductionDays, 0);
  assert.equal(get('a@x', '2026-12-02').deductionDays, 0.5);
  assert.equal(get('a@x', '2026-12-03').deductionDays, 0.25);
  assert.equal(get('a@x', '2026-12-06').deductionDays, 1);
  assert.equal(get('a@x', '2026-12-07').deductionDays, 0);
  assert.equal(get('a@x', '2026-12-07').status, STATUS.ON_TIME);
  // a later filter still counts the 3rd late from the first penalised day
  const later = buildRows(emps, logs, '2026-12-02', '2026-12-02', now, { holidays });
  assert.equal(later.find((r) => r.email === 'a@x').deductionDays, 0.5);
});

test('buildRows: the every-3rd first-tier counter starts at the HR period start, penalties only from 2026-11-30', () => {
  const emps = [{ email: 'a@x', name: 'A', firstDate: '2026-09-01' }];
  const at = (date) => L('a@x', date, 'check_in', `${date}T04:50:00Z`); // 07:50 = 20 min late
  const logs = [at('2026-11-18'), at('2026-11-19'), at('2026-11-30')];
  const now = { date: '2026-12-01', time: '10:00', minutes: 600 };
  const rows = buildRows(emps, logs, '2026-11-18', '2026-12-01', now, { periodStart: '2026-09-20' });
  const get = (date) => rows.find((r) => r.date === date);
  assert.equal(get('2026-11-19').deductionDays, 0); // before the start date: counted, never penalised
  assert.equal(get('2026-11-19').status, STATUS.LATE_QUARTER);
  assert.equal(get('2026-11-30').deductionDays, 0.5); // 3rd first-tier late of the period
});
