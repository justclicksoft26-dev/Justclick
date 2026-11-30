// Who may sign in to the web check-in: only emails registered on an employee (MongoDB `employees`, loaded from the ERP's
// EMPLOYEES.E_MAIL). Nobody is added by punching any more. Also the typo hints for an email that is not registered.
import { getDb } from '../mongo.js';

const TTL_MS = 60 * 1000;
let cache = { at: 0, list: [] };

/** Emails of active employees (cached for a minute: used for every sign-in and for the typo hints). */
async function registeredEmails() {
  if (Date.now() - cache.at < TTL_MS) return cache.list;
  const docs = await (await getDb()).collection('employees').find({ active: { $ne: false } }, { projection: { email: 1 } }).toArray();
  cache = { at: Date.now(), list: docs.map((d) => String(d.email).toLowerCase()) };
  return cache.list;
}

export const forgetEmails = () => { cache = { at: 0, list: [] }; };

export async function isRegistered(email) {
  return (await registeredEmails()).includes(email);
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
  return closeEmails(typed, await registeredEmails());
}
