// Report over the web check-in system (collections `employees` and `attendance_logs` in MongoDB, written by
// checkin/routes.js; connection in mongo.js).
import { getDb } from './mongo.js';
import { LATE_TIERS, latePenalty, penaltyText } from './posting.js';
import { listHolidays } from './holidays.js';
import { query } from './db.js';

const TZ = 'Asia/Riyadh';
const WEEKEND = [5, 6]; // Friday, Saturday (JS getDay)
const DAY_CLOSE = 14 * 60; // 2:00 PM, after this the day is over

// ---- the regulation (minutes since midnight, Riyadh time) ----
//  07:30 - 07:45  start of the day (on time)
//  07:45 - 08:00  late: first quarter of a day
//  after 08:00    late: second, half a day
//  13:00 - 14:00  exit (from 2026-11-30; check-in opens 06:00)
//  no check-in and no check-out = absent
export const STATUS = {
  ON_TIME: 'في الموعد',
  LATE_QUARTER: 'تأخير أول ربع يوم',
  LATE_HALF: 'تأخير ثاني نصف يوم',
  ABSENT: 'غياب',
};
// From this date the web check-in is penalised with the same late-penalty tiers as the on-site attendance
// (posting.js: LATE_TIERS / latePenalty); days before it keep the old classification and carry no penalty.
export const DEDUCTION_FROM = '2026-11-30';
export const HOLIDAY_STATUS = 'عطلة رسمية';
export const LATE = 'تأخير';
const FREE_LATE_MIN = 15; // same grace as the on-site rule
const START = 7 * 60 + 30;
const QUARTER_FROM = 7 * 60 + 45;
const HALF_FROM = 8 * 60;

export const toMinutes = (hhmm) => {
  if (!hhmm) return null;
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

/** Status of one day from the two punch times ("HH:MM" or null). */
export function classifyDay(checkIn, checkOut) {
  if (!checkIn && !checkOut) return { status: STATUS.ABSENT, note: 'لم يبصم حضور ولا انصراف' };
  let status;
  let note = '';
  if (!checkIn) {
    status = STATUS.ABSENT;
    note = 'بصمة انصراف بدون حضور';
  } else {
    const m = toMinutes(checkIn);
    status = m >= HALF_FROM ? STATUS.LATE_HALF : m >= QUARTER_FROM ? STATUS.LATE_QUARTER : STATUS.ON_TIME;
  }
  return { status, note };
}

// ---- time helpers ----
const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
const parts = (d) => Object.fromEntries(fmt.formatToParts(d).map((x) => [x.type, x.value]));
export const riyadhNow = (d = new Date()) => {
  const p = parts(d);
  const h = Number(p.hour) % 24;
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${String(h).padStart(2, '0')}:${p.minute}`, minutes: h * 60 + Number(p.minute) };
};
const AR_DAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
const dayOf = (iso) => new Date(`${iso}T00:00:00Z`).getUTCDay();
const addDay = (iso) => new Date(Date.parse(`${iso}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);

/**
 * Pure part: employees + logs -> report rows (now is injectable for tests).
 * opts.holidays: [{ from, to }] official holidays for everybody: nobody is absent or penalised on those days.
 * opts.deductFrom: first day with late penalties (defaults to DEDUCTION_FROM).
 * opts.periodStart: HR period start; the "every 3rd first-tier late" count restarts there, like on-site.
 */
export function buildRows(employees, logs, from, to, now = riyadhNow(), opts = {}) {
  const { holidays = [], deductFrom = DEDUCTION_FROM, periodStart = null } = opts;
  const isHoliday = (d) => holidays.some((h) => d >= h.from && d <= h.to);
  const byKey = new Map(); // "email|date" -> { in, out }
  for (const l of logs) {
    const k = `${l.email}|${l.date}`;
    const v = byKey.get(k) ?? {};
    v[l.type === 'check_in' ? 'in' : 'out'] = riyadhNow(l.recordedAt).time;
    byKey.set(k, v);
  }
  const rows = [];
  const firstTier = new Map(); // "email|period" -> first-tier late days so far
  // start at the HR period start so the first-tier count matches the on-site one, even if `from` is later
  const countFrom = periodStart && periodStart < deductFrom ? periodStart : deductFrom;
  for (let date = from < countFrom ? from : countFrom; date <= to; date = addDay(date)) {
    if (date > now.date) break; // future
    if (WEEKEND.includes(dayOf(date))) continue;
    const closed = date < now.date || now.minutes >= DAY_CLOSE; // today is still open until 2:00 PM
    const holiday = isHoliday(date);
    for (const e of employees) {
      if (date < e.firstDate) continue; // not an employee yet
      const p = byKey.get(`${e.email}|${date}`) ?? {};
      if (!p.in && !p.out && (holiday || !closed)) continue; // holiday: never absent; today: not absent until the day ends
      let { status, note } = classifyDay(p.in, p.out);
      let lateMinutes = 0;
      let days = 0;
      if (holiday) {
        status = HOLIDAY_STATUS;
        note = 'عطلة رسمية';
      } else if (p.in) {
        const late = toMinutes(p.in) - START;
        const penalised = date >= deductFrom; // earlier days only feed the every-3rd counter, nothing changes for them
        let d = 0;
        if (late > FREE_LATE_MIN) {
          if (late <= LATE_TIERS.t1Max) {
            const key = `${e.email}|${periodStart && date >= periodStart ? 'period' : 'before'}`;
            const n = (firstTier.get(key) ?? 0) + 1;
            firstTier.set(key, n);
            d = n % 3 === 0 ? 0.5 : 0;
          } else {
            d = latePenalty(late);
          }
        }
        if (penalised) {
          lateMinutes = late > FREE_LATE_MIN ? late : 0;
          days = d;
          status = lateMinutes ? LATE : STATUS.ON_TIME;
        }
      }
      if (date < from) continue;
      const missingOut = p.in && !p.out && closed ? 'لم يبصم الانصراف' : '';
      rows.push({
        email: e.email,
        name: e.name || e.email.split('@')[0],
        date,
        dayName: AR_DAYS[dayOf(date)],
        checkIn: p.in ?? null,
        checkOut: p.out ?? null,
        status,
        lateMinutes,
        deductionDays: days,
        penalty: penaltyText(days),
        note: note || missingOut,
      });
    }
  }
  return rows.sort((a, b) => (a.date === b.date ? a.email.localeCompare(b.email) : a.date < b.date ? 1 : -1));
}

/** Rows of the report: one per registered employee per working day in [from, to]. */
export async function getWebAttendance(from, to, emails = []) {
  const d = await getDb();
  const empFilter = { active: { $ne: false }, ...(emails.length ? { email: { $in: emails } } : {}) };
  // holidays that cover (nearly) every active employee also cover the web check-in (those employees have no ERP record)
  let holidays = [];
  let periodStart = DEDUCTION_FROM;
  try {
    const h = await listHolidays();
    holidays = h.holidays.filter((x) => x.employees >= h.activeEmployees * 0.9).map((x) => ({ from: x.from, to: x.to }));
    periodStart = (await query(`SELECT TO_CHAR(MONTH_START_DATE,'YYYY-MM-DD') PS FROM HR_SYS_INFO FETCH FIRST 1 ROW ONLY`)).rows[0]?.PS ?? DEDUCTION_FROM;
  } catch (e) {
    console.error('web-attendance: ERP holidays unavailable:', e.message);
  }
  const employees = await d.collection('employees').find(empFilter).sort({ email: 1 }).toArray();
  // the every-3rd counter runs from the HR period start (like the on-site report), so read logs from there
  const logsFrom = [from, periodStart, DEDUCTION_FROM].sort()[0];
  const logs = await d.collection('attendance_logs')
    .find({ date: { $gte: logsFrom, $lte: to }, email: { $in: employees.map((e) => e.email) } })
    .toArray();
  return buildRows(employees, logs, from, to, riyadhNow(), { holidays, periodStart });
}
