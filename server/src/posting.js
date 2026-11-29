import { query, withTransaction } from './db.js';

// "ترحيل المواعيد الفعلية" (APEX page 254): turns raw punches (ATT_EMP) into one actual-times row per
// employee per day (EMP_IO_TIMES) by calling the ERP's own POST_IO_EMP_PRC, then reads those rows back
// for the actual-times grid and the late/absence report.

const ymd = (c) => `TO_CHAR(${c},'YYYY-MM-DD')`;
const hhmm = (c) => `TO_CHAR(${c},'HH24:MI')`;

export async function getDefaults() {
  const { rows } = await query(
    `SELECT ${ymd('MONTH_START_DATE')} F, ${ymd('MONTH_END_DATE')} T, CURR_YEAR Y, CURR_MONTH M FROM HR_SYS_INFO FETCH FIRST 1 ROW ONLY`,
  );
  return { from: rows[0].F, to: rows[0].T, year: rows[0].Y, month: rows[0].M };
}

export async function getLookups() {
  const look = async (parent) =>
    (await query('SELECT LOOK_UP_ID ID, TRIM(LOOK_UP_NAME_AR) NAME FROM LOOK_UP WHERE PARENT_ID = :p ORDER BY LOOK_UP_ID', { p: parent })).rows
      .map((r) => ({ id: r.ID, name: r.NAME }));
  return { depts: await look(8), jobs: await look(12) };
}

const ids = (list) => (Array.isArray(list) ? list.map(Number).filter((n) => Number.isInteger(n) && n >= 0) : []);

/** Employees in scope, as the ERP screen does: those with an EMP_VAR_STATUS row for the current HR period. */
export async function selectEmployees({ from, depts = [], jobs = [], emps = [], branches = [], workMode = '' }, exec = query) {
  const hr = await getDefaults();
  const binds = { y: hr.year, m: hr.month, f: from };
  // work type filter: 1 = online, 0 = on-site, anything else = both
  const mode = String(workMode) === '1' || String(workMode) === '0' ? Number(workMode) : null;
  if (mode != null) binds.wm = mode;
  const filter = (col, list, tag) => {
    const v = ids(list);
    if (!v.length) return '';
    v.forEach((n, i) => { binds[`${tag}${i}`] = n; });
    return ` AND ${col} IN (${v.map((_, i) => `:${tag}${i}`).join(',')})`;
  };
  const sql = `SELECT ev.EMP_ID, ${ymd('e.HIRE_DATE')} HIRE, ${ymd('e.END_SERVICE_DATE')} ENDED
      FROM EMPLOYEES e JOIN EMP_VAR_STATUS ev ON ev.EMP_ID = e.EMP_ID
     WHERE ev.VAR_YEAR = :y AND ev.VAR_MONTH = :m
       AND (e.END_SERVICE_DATE IS NULL OR e.END_SERVICE_DATE > TO_DATE(:f,'YYYY-MM-DD'))
       ${mode != null ? 'AND e.WORK_MODE = :wm' : ''}
       ${filter('ev.DEPT_CODE', depts, 'd')}${filter('ev.JOB_CODE', jobs, 'j')}${filter('ev.EMP_ID', emps, 'e')}${filter('e.BRANCH_ID', branches, 'b')}
     ORDER BY ev.EMP_ID`;
  const { rows } = await exec(sql, binds);
  return rows.map((r) => ({ id: r.EMP_ID, hire: r.HIRE, ended: r.ENDED }));
}

const addDays = (s, n) => {
  const d = new Date(`${s}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

const shiftGap = (msg) => {
  const m = /has no determined shift in (\d{2}-[A-Z]{3}-\d{2,4})/i.exec(msg ?? '');
  return m ? `لا يوجد دوام محدد بتاريخ ${m[1]}` : 'تعذر الترحيل لهذا الموظف';
};

/**
 * Same steps as the APEX process: per employee delete the period's EMP_IO_TIMES rows, then call
 * POST_IO_EMP_PRC. Differences: an employee failing (usually "no shift on a date") is rolled back and
 * reported instead of failing the whole run, and the range starts at the hire date.
 */
export async function postActualTimes(filters) {
  const { from, to } = filters;
  const emps = await selectEmployees(filters);
  const hr = (await query('SELECT MAX_OUT_IN_DAY X FROM HR_SYS_INFO FETCH FIRST 1 ROW ONLY')).rows[0];

  return withTransaction(async ({ exec }) => {
    const posted = [];
    const skipped = [];
    for (const e of emps) {
      const start = e.hire && e.hire > from ? e.hire : from;
      const end = e.ended && addDays(e.ended, -1) < to ? addDays(e.ended, -1) : to;
      if (start > end) {
        skipped.push({ id: e.id, reason: 'خارج فترة الخدمة' });
        continue;
      }
      await exec('SAVEPOINT emp_sp');
      try {
        await exec(
          `DELETE FROM EMP_IO_TIMES WHERE EMP_ID = :e AND FROM_IO_DATE BETWEEN TO_DATE(:f,'YYYY-MM-DD') AND TO_DATE(:t,'YYYY-MM-DD')`,
          { e: e.id, f: start, t: end },
        );
        await exec(
          `BEGIN POST_IO_EMP_PRC(:e, TO_DATE(:f,'YYYY-MM-DD'), TO_DATE(:t,'YYYY-MM-DD'), :x); END;`,
          { e: e.id, f: start, t: end, x: hr.X },
        );
        await clearFreeLate(exec, e.id, start, end);
        await dropPendingAbsence(exec, e.id, start, end);
        posted.push(e.id);
      } catch (err) {
        await exec('ROLLBACK TO emp_sp');
        skipped.push({ id: e.id, reason: shiftGap(err.message) });
      }
    }
    return { employees: emps.length, posted: posted.length, skipped };
  });
}

// A punch up to this many minutes after the shift start is on time, whatever the employee's own grace is.
export const FREE_LATE_MIN = 15;

const minOfDay = (c) => `(TO_NUMBER(TO_CHAR(${c},'HH24')) * 60 + TO_NUMBER(TO_CHAR(${c},'MI')))`;

/**
 * The ERP flags any minute past the shift start as late (IN_FLAG 1); turn the ones within the free window back into attended (111).
 * Same for a punch on an official holiday of the employee: that is attendance on a day off, never a late.
 */
export async function clearFreeLate(exec, empId, from, to) {
  const r = await exec(
    `UPDATE EMP_IO_TIMES SET IN_FLAG = 111, IN_DESC = 'IN_OUT', LATE_IN = NULL
      WHERE IN_FLAG = 1 AND PERMESSION_TIME_IN IS NULL AND IN_TIME IS NOT NULL
        AND (${minOfDay('IN_TIME')} - ${minOfDay('SHIFT_DATE_FROM')} <= :free
             OR EXISTS (SELECT 1 FROM OFFCIAL_HOLIDAY_D hd JOIN OFFCIAL_HOLIDAY_M hm ON hm.HOLIDAY_ID = hd.HOLIDAY_ID
                         WHERE hd.EMP_ID = EMP_IO_TIMES.EMP_ID AND hm.F_DATE IS NOT NULL
                           AND EMP_IO_TIMES.FROM_IO_DATE BETWEEN hm.F_DATE AND hm.T_DATE))
        ${empId == null ? '' : "AND EMP_ID = :e AND FROM_IO_DATE BETWEEN TO_DATE(:f,'YYYY-MM-DD') AND TO_DATE(:t,'YYYY-MM-DD')"}`,
    empId == null ? { free: FREE_LATE_MIN } : { free: FREE_LATE_MIN, e: empId, f: from, t: to },
  );
  return r.rowsAffected;
}

/**
 * POST_IO_EMP_PRC writes an absence row (IN_FLAG 5) for every day of the range before it looks at the punches.
 * A day that has not happened yet must not stay as absence, so those empty rows are removed
 * (the next posting rebuilds them). Today's rows are kept.
 */
export async function dropPendingAbsence(exec, empId, from, to) {
  const r = await exec(
    `DELETE FROM EMP_IO_TIMES
      WHERE EMP_ID = :e AND FROM_IO_DATE BETWEEN TO_DATE(:f,'YYYY-MM-DD') AND TO_DATE(:t,'YYYY-MM-DD')
        AND IN_FLAG = 5 AND IN_TIME IS NULL AND OUT_TIME IS NULL
        AND FROM_IO_DATE > TRUNC(SYSDATE)`,
    { e: empId, f: from, t: to },
  );
  return r.rowsAffected;
}

/** EMPLOYEES.WORK_MODE: 1 = online, anything else = on-site. */
export const workModeLabel = (v) => (Number(v) === 1 ? 'أونلاين' : 'حضوري');

const toMin = (s) => (s ? Number(s.slice(0, 2)) * 60 + Number(s.slice(3)) : null);

// IN_FLAG / OUT_FLAG values written by POST_IO_EMP_PRC
const IN_LABEL = { 5: 'غائب', 7: 'بدون بصمة حضور', 111: 'حاضر', 113: 'إجازة أسبوعية', 114: 'إجازة', 115: 'مأمورية', 3: 'إذن' };

export function describe(r, grace) {
  const out = { lateMinutes: 0, status: IN_LABEL[r.IN_FLAG] ?? 'حاضر' };
  if (r.IN_FLAG === 1) {
    const mins = toMin(r.IN_T) - toMin(r.SHIFT_F);
    if (mins > Math.max(grace, FREE_LATE_MIN)) {
      out.lateMinutes = mins;
      out.status = 'تأخير';
    } else {
      out.status = 'حاضر';
    }
  }
  return out;
}

/** Posted actual times for the range, one row per employee per day. */
export async function getActualTimes(filters) {
  const { from, to } = filters;
  const emps = await selectEmployees(filters);
  if (!emps.length) return [];
  // the every-3rd-time rule counts inside the HR period (HR_SYS_INFO), not inside the report filter,
  // so rows are read from the period start and trimmed to the filter after the penalties are set
  const { PS: ps } = (await query(`SELECT ${ymd('MONTH_START_DATE')} PS FROM HR_SYS_INFO FETCH FIRST 1 ROW ONLY`)).rows[0] ?? {};
  const readFrom = ps && ps < from ? ps : from;
  const binds = { f: readFrom, t: to };
  emps.forEach((e, i) => { binds[`i${i}`] = e.id; });
  const { rows } = await query(
    `SELECT x.EMP_ID, TRIM(e.EMP_NAME_AR) NAME, e.WORK_MODE WM, e.BRANCH_ID, TRIM(br.BRANCH_NAME_AR) BRANCH, ${ymd('x.FROM_IO_DATE')} D, ${hhmm('x.IN_TIME')} IN_T, ${hhmm('x.OUT_TIME')} OUT_T,
            x.IN_FLAG, x.OUT_FLAG, ${hhmm('x.SHIFT_DATE_FROM')} SHIFT_F, ${hhmm('x.SHIFT_DATE_TO')} SHIFT_T, NVL(g.GRACE_MIN, 0) GRACE
       FROM EMP_IO_TIMES x JOIN EMPLOYEES e ON e.EMP_ID = x.EMP_ID
       LEFT JOIN BRANCHES br ON br.BRANCH_ID = e.BRANCH_ID
       LEFT JOIN ATTM_EMP_SETTING g ON g.EMP_ID = x.EMP_ID
      WHERE x.FROM_IO_DATE BETWEEN TO_DATE(:f,'YYYY-MM-DD') AND TO_DATE(:t,'YYYY-MM-DD')
        AND x.EMP_ID IN (${emps.map((_, i) => `:i${i}`).join(',')})
      ORDER BY x.EMP_ID, x.FROM_IO_DATE`,
    binds,
  );
  const dayNames = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
  const firstTier = new Map(); // first-tier late days seen so far per employee and period: the deduction lands on every 3rd
  const all = rows.map((r) => {
    const d = describe(r, r.GRACE);
    let days = 0;
    if (d.lateMinutes) {
      if (d.lateMinutes <= LATE_TIERS.t1Max) {
        const key = `${r.EMP_ID}|${ps && r.D >= ps ? 'period' : 'before'}`;
        const n = (firstTier.get(key) ?? 0) + 1;
        firstTier.set(key, n);
        days = n % 3 === 0 ? 0.5 : 0;
      } else {
        days = latePenalty(d.lateMinutes);
      }
    }
    const penalty = penaltyText(days);
    return {
      days,
      code: String(r.EMP_ID),
      name: r.NAME,
      branch: r.BRANCH ?? '',
      workMode: workModeLabel(r.WM),
      date: r.D,
      dayName: dayNames[new Date(`${r.D}T00:00:00Z`).getUTCDay()],
      checkIn: r.IN_T,
      checkOut: r.OUT_T ?? (r.IN_T ? 'بدون انصراف' : null),
      shift: r.SHIFT_F ? `${r.SHIFT_F} - ${r.SHIFT_T}` : null,
      lateMinutes: d.lateMinutes,
      status: d.status,
      penalty,
    };
  });
  return all.filter((r) => r.date >= from);
}

/** Penalty in days -> Arabic text (0.5 = نصف يوم, 1.5 = يوم ونصف ...). */
export function penaltyText(days) {
  if (!days) return '-';
  const whole = Math.floor(days);
  const frac = days - whole;
  const f = { 0.25: 'ربع يوم', 0.5: 'نصف يوم', 0.75: 'ثلاثة أرباع يوم' }[frac];
  const w = whole === 0 ? '' : whole === 1 ? 'يوم' : whole === 2 ? 'يومان' : `${whole} أيام`;
  if (!f) return w;
  if (!w) return f;
  return whole === 1 && frac === 0.5 ? 'يوم ونصف' : `${w} و${f}`;
}

/**
 * Late penalty rule (minutes after the shift start, shift 06:00):
 *  - up to 15 min is not late; 16–35 min (06:16–06:35): every 3 times = نصف يوم
 *  - 36–55 min  (06:36–06:55): each time = ربع يوم
 *  - 56–90 min  (06:56–07:30): each time = نصف يوم
 *  - over 90 min (after 07:30): not covered by the rule, counted as يوم كامل
 */
export const LATE_TIERS = { t1Max: 35, t2Max: 55, t3Max: 90 };

export function latePenalty(minutes) {
  if (minutes <= LATE_TIERS.t1Max) return 0; // grouped: see lateDeduction
  if (minutes <= LATE_TIERS.t2Max) return 0.25;
  if (minutes <= LATE_TIERS.t3Max) return 0.5;
  return 1;
}

export function lateDeduction({ tier1, tier2, tier3, over }) {
  return Math.floor(tier1 / 3) * 0.5 + tier2 * 0.25 + tier3 * 0.5 + over;
}

/** Late/absence counts per employee, from the posted rows (employees with nothing posted are not listed). */
export function summarizeLateAbsent(rows, activeCodes) {
  const by = new Map();
  for (const r of rows) {
    if (!activeCodes.has(r.code)) continue;
    const s = by.get(r.code) ?? {
      code: r.code, name: r.name, branch: r.branch, workMode: r.workMode, lateCount: 0, lateMinutes: 0, absentCount: 0,
      tier1: 0, tier2: 0, tier3: 0, over: 0, days: 0, b30: 0, b120: 0, bOver: 0, deductionDays: 0, penalty: '-',
    };
    if (r.status === 'تأخير') {
      s.lateCount++;
      s.lateMinutes += r.lateMinutes;
      s.days += r.days;
      const m = r.lateMinutes;
      if (m <= LATE_TIERS.t1Max) s.tier1++;
      else if (m <= LATE_TIERS.t2Max) s.tier2++;
      else if (m <= LATE_TIERS.t3Max) s.tier3++;
      else s.over++;
      // report columns: late 15-30 min / 30 min-2 h / over 2 h (up to 15 min is not late)
      if (m <= 30) s.b30++;
      else if (m <= 120) s.b120++;
      else s.bOver++;
    } else if (r.status === 'غائب') {
      s.absentCount++;
    }
    by.set(r.code, s);
  }
  return [...by.values()].map((s) => {
    const { days, ...rest } = s;
    return { ...rest, deductionDays: days, penalty: penaltyText(days) };
  });
}

/**
 * Posted data range for the report screens: the last 30 days ending at the newest posted day, so the
 * default filter always lands on dates that actually have data.
 */
export async function getPostedRange() {
  const r = (await query(
    `SELECT ${ymd('MIN(FROM_IO_DATE)')} MN, ${ymd('MAX(FROM_IO_DATE)')} MX FROM EMP_IO_TIMES WHERE FROM_IO_DATE <= TRUNC(SYSDATE)`,
  )).rows[0];
  if (!r?.MX) return null;
  const from = addDays(r.MX, -29);
  return { min: r.MN, max: r.MX, from: from < r.MN ? r.MN : from, to: r.MX };
}
