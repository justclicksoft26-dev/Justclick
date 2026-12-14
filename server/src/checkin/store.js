// Storage of the web check-in, all in the ERP's Oracle schema (no other database):
//   who may sign in : EMPLOYEES.E_MAIL (the email must already be registered on an active employee)
//   punches         : ATT_EMP, one 'I' (check-in) and one 'O' (check-out) row per employee per day,
//                     the same rows the on-site device writes; "ترحيل المواعيد الفعلية" turns them into EMP_IO_TIMES.
import { query } from '../db.js';

const TTL_MS = 60 * 1000;
let cache = { at: 0, list: [] };

/** Registered emails of active employees (cached for a minute: used for every sign-in and for the typo hints). */
async function registeredEmails() {
  if (Date.now() - cache.at < TTL_MS) return cache.list;
  const { rows } = await query(
    `SELECT EMP_ID, LOWER(TRIM(E_MAIL)) MAIL FROM EMPLOYEES
      WHERE E_MAIL IS NOT NULL AND NVL(EMP_ACTIVE, 'Y') = 'Y' AND NVL(END_SERVICE_FLG, 'N') <> 'Y'`,
  );
  cache = { at: Date.now(), list: rows.map((r) => ({ id: r.EMP_ID, mail: r.MAIL })) };
  return cache.list;
}

export const forgetEmails = () => { cache = { at: 0, list: [] }; };

export async function isInactiveEmail(email) {
  const { rows } = await query(
    `SELECT COUNT(*) C FROM EMPLOYEES WHERE LOWER(TRIM(E_MAIL)) = :mail
        AND (NVL(EMP_ACTIVE, 'Y') <> 'Y' OR NVL(END_SERVICE_FLG, 'N') = 'Y')`,
    { mail: email },
  );
  return rows[0].C > 0;
}

/** The employee that owns this email, or null when it is not registered. */
export async function findByEmail(email) {
  const hit = (await registeredEmails()).find((r) => r.mail === email);
  if (!hit) return null;
  const r = (await query('SELECT EMP_ID, TRIM(EMP_NAME_AR) NAME FROM EMPLOYEES WHERE EMP_ID = :id', { id: hit.id })).rows[0];
  return r ? { id: r.EMP_ID, name: r.NAME ?? '' } : null;
}

function distance(a, b) {
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const up = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = up;
    }
  }
  return prev[b.length];
}

const words = (local) => local.split(/[._-]+/).filter(Boolean).sort().join('.');

/**
 * Registered emails that look like a mistyped one: a few characters off, a missing or extra dot/underscore,
 * the wrong domain, or the same name parts in another order. At most 3, closest first.
 */
export function closeEmails(typed, registered) {
  const [tl, td = ''] = typed.split('@');
  if (!tl || tl.length < 3) return [];
  const out = [];
  for (const mail of registered) {
    const [ml, md = ''] = mail.split('@');
    let d = distance(tl, ml) + (td && td !== md ? 1 : 0);
    if (words(tl) === words(ml)) d = Math.min(d, 1);
    const limit = Math.max(2, Math.floor(ml.length * 0.2));
    if (d <= limit) out.push({ mail, d });
  }
  return out.sort((a, b) => a.d - b.d || a.mail.localeCompare(b.mail)).slice(0, 3).map((x) => x.mail);
}

export async function suggestEmails(typed) {
  return closeEmails(typed, (await registeredEmails()).map((r) => r.mail));
}

/** Today's punches of one employee: { in: 'HH:MM' | null, out: 'HH:MM' | null }. */
export async function dayPunches(empId, date) {
  const { rows } = await query(
    `SELECT ATT_FLAG F, TO_CHAR(ATT_TIME, 'HH24:MI') T FROM ATT_EMP
      WHERE EMP_ID = :id AND ATT_DATE = TO_DATE(:d, 'YYYY-MM-DD') AND ATT_FLAG IN ('I', 'O')`,
    { id: empId, d: date },
  );
  const at = (f) => rows.find((r) => r.F === f)?.T ?? null;
  return { in: at('I'), out: at('O') };
}

let meta;

/** Stores one punch ('I' or 'O') at the local time `ts` (YYYY-MM-DD HH:MM:SS); false when that one is already there. */
export async function recordPunch(empId, flag, ts) {
  meta ??= (await query('SELECT COMPANY_CODE C, FISCAL_YEAR F FROM HR_SYS_INFO FETCH FIRST 1 ROW ONLY')).rows[0] ?? {};
  try {
    // one statement: insert only when that employee has no punch of this kind on that day (a double tap stores once)
    const r = await query(
      `INSERT INTO ATT_EMP (EMP_ID, ATT_TIME, ATT_FLAG, COMPANY_CODE, FISCAL_YEAR, BRANCH_ID)
       SELECT :id, TO_DATE(:t, 'YYYY-MM-DD HH24:MI:SS'), :f, :c, :y, 0 FROM DUAL
        WHERE NOT EXISTS (SELECT 1 FROM ATT_EMP WHERE EMP_ID = :id AND ATT_FLAG = :f
                            AND ATT_DATE = TO_DATE(SUBSTR(:t, 1, 10), 'YYYY-MM-DD'))`,
      { id: empId, t: ts, f: flag, c: meta.C ?? null, y: meta.F ?? null },
    );
    return r.rowsAffected === 1;
  } catch (e) {
    if (e?.errorNum === 1) return false; // the unique key (EMP_ID, ATT_DATE, ATT_FLAG), where the schema has one
    throw e;
  }
}
