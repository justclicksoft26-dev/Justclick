// Shift times of each work type (EMPLOYEES.WORK_MODE: 0 = on-site حضوري, 1 = online أونلاين), set on the shifts screen.
// Stored in this module's own table ATTM_WORK_SHIFT (one row per work mode). Every employee follows the times of their type:
//   - start/end become the employee's ERP shift (SHIFT_EMP), which the posting (POST_IO_EMP_PRC) uses for lateness;
//   - the check-in/check-out windows drive the web check-in page.
import { query } from './db.js';

export const WORK_TYPES = { ONSITE: { mode: 0, name: 'حضوري' }, ONLINE: { mode: 1, name: 'أونلاين' } };
export const typeOfMode = (mode) => (Number(mode) === 1 ? 'ONLINE' : 'ONSITE');

// Defaults = the times in use before this screen existed.
export const DEFAULT_SHIFTS = {
  ONSITE: { start: '06:00', end: '13:30', inFrom: '05:00', inTo: '13:00', outFrom: '13:00', outTo: '14:00' },
  ONLINE: { start: '07:30', end: '14:00', inFrom: '06:00', inTo: '13:00', outFrom: '13:00', outTo: '14:00' },
};

const FIELDS = ['start', 'end', 'inFrom', 'inTo', 'outFrom', 'outTo'];
const COLS = { start: 'SHIFT_START', end: 'SHIFT_END', inFrom: 'IN_FROM', inTo: 'IN_TO', outFrom: 'OUT_FROM', outTo: 'OUT_TO' };
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
export const toMin = (s) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));

/** { errors, values } for one shift. Times are HH:MM; each window ends after it starts and the start is inside check-in. */
export function validateShift(body) {
  const errors = {};
  const v = {};
  for (const f of FIELDS) {
    v[f] = String(body?.[f] ?? '').trim();
    if (!TIME_RE.test(v[f])) errors[f] = 'وقت غير صحيح';
  }
  if (Object.keys(errors).length) return { errors, values: v };
  const m = Object.fromEntries(FIELDS.map((f) => [f, toMin(v[f])]));
  if (m.end <= m.start) errors.end = 'نهاية الدوام بعد بدايته';
  if (m.inTo <= m.inFrom) errors.inTo = 'نهاية فترة الحضور بعد بدايتها';
  if (m.outTo <= m.outFrom) errors.outTo = 'نهاية فترة الانصراف بعد بدايتها';
  if (m.start < m.inFrom || m.start >= m.inTo) errors.start = 'بداية الدوام داخل فترة تسجيل الحضور';
  if (m.outFrom < m.inFrom) errors.outFrom = 'الانصراف لا يبدأ قبل الحضور';
  return { errors, values: v };
}

/** Creates ATTM_WORK_SHIFT when missing (also run by setup-db.js). */
export async function ensureShiftTable() {
  const n = (await query(`SELECT COUNT(*) C FROM USER_TABLES WHERE TABLE_NAME = 'ATTM_WORK_SHIFT'`)).rows[0].C;
  if (n > 0) return false;
  await query(`
    CREATE TABLE ATTM_WORK_SHIFT (
      WORK_MODE    NUMBER(1)    NOT NULL,
      SHIFT_START  VARCHAR2(5)  NOT NULL,
      SHIFT_END    VARCHAR2(5)  NOT NULL,
      IN_FROM      VARCHAR2(5)  NOT NULL,
      IN_TO        VARCHAR2(5)  NOT NULL,
      OUT_FROM     VARCHAR2(5)  NOT NULL,
      OUT_TO       VARCHAR2(5)  NOT NULL,
      UPDATED_AT   DATE         DEFAULT SYSDATE NOT NULL,
      CONSTRAINT ATTM_WORK_SHIFT_PK PRIMARY KEY (WORK_MODE),
      CONSTRAINT ATTM_WORK_SHIFT_CK CHECK (WORK_MODE IN (0, 1))
    )`);
  return true;
}

let cache = { at: 0, shifts: null };
export const forgetShifts = () => { cache = { at: 0, shifts: null }; };

/** Both shifts ({ ONSITE, ONLINE }): saved rows over the defaults. Cached 30 s (read on every check-in). */
export async function getShifts() {
  if (cache.shifts && Date.now() - cache.at < 30 * 1000) return cache.shifts;
  let rows = [];
  try {
    rows = (await query(
      `SELECT WORK_MODE, ${Object.values(COLS).join(', ')}, TO_CHAR(UPDATED_AT,'YYYY-MM-DD HH24:MI') UPDATED FROM ATTM_WORK_SHIFT`,
    )).rows;
  } catch (e) {
    if (e?.errorNum !== 942) throw e; // table not created yet (npm run db:setup): the defaults apply
  }
  const shifts = {};
  for (const [type, { mode, name }] of Object.entries(WORK_TYPES)) {
    const r = rows.find((x) => Number(x.WORK_MODE) === mode);
    const saved = r ? Object.fromEntries(FIELDS.map((f) => [f, r[COLS[f]]])) : {};
    shifts[type] = { type, mode, name, ...DEFAULT_SHIFTS[type], ...saved, updatedAt: r?.UPDATED ?? null };
  }
  cache = { at: Date.now(), shifts };
  return shifts;
}

export async function saveShift(type, v) {
  await ensureShiftTable();
  await query(
    `MERGE INTO ATTM_WORK_SHIFT t USING (SELECT :m WORK_MODE FROM DUAL) s ON (t.WORK_MODE = s.WORK_MODE)
     WHEN MATCHED THEN UPDATE SET SHIFT_START = :s1, SHIFT_END = :s2, IN_FROM = :i1, IN_TO = :i2, OUT_FROM = :o1, OUT_TO = :o2, UPDATED_AT = SYSDATE
     WHEN NOT MATCHED THEN INSERT (WORK_MODE, SHIFT_START, SHIFT_END, IN_FROM, IN_TO, OUT_FROM, OUT_TO)
                           VALUES (:m, :s1, :s2, :i1, :i2, :o1, :o2)`,
    { m: WORK_TYPES[type].mode, s1: v.start, s2: v.end, i1: v.inFrom, i2: v.inTo, o1: v.outFrom, o2: v.outTo },
  );
  forgetShifts();
  return (await getShifts())[type];
}

/** The shift of one employee (by WORK_MODE). */
export async function shiftOfEmployee(empId) {
  const r = (await query('SELECT WORK_MODE WM FROM EMPLOYEES WHERE EMP_ID = :id', { id: empId })).rows[0];
  return (await getShifts())[typeOfMode(r?.WM)];
}

/** EMP_IDs (still in service) of one work type. */
export async function employeesOfType(type) {
  return (await query(
    `SELECT EMP_ID FROM EMPLOYEES WHERE NVL(WORK_MODE, 0) = :m AND NVL(END_SERVICE_FLG, 'N') <> 'Y' ORDER BY EMP_ID`,
    { m: WORK_TYPES[type].mode },
  )).rows.map((r) => r.EMP_ID);
}
