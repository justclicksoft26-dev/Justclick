// Web check-in for staff: registered email -> (OTP) -> Check in / Check out.
// Mounted at /api/attendance BEFORE the ERP's requireAuth: these users sign in with their email, not the ERP login.
// Everything is stored in Oracle (see store.js): the email must already be on an employee (EMPLOYEES.E_MAIL).
import crypto from 'node:crypto';
import express from 'express';
import jwt from 'jsonwebtoken';
import { sendOtp } from './mailer.js';
import { localParts, localStamp, now, windows } from './slots.js';
import { postEmployeeDay } from '../online-posting.js';
import { dayPunches, findByEmail, recordPunch, suggestEmails } from './store.js';
import { shiftOfEmployee } from '../work-shifts.js';

// separate secret so a check-in token can never be used as an ERP session
const SECRET = (process.env.CHECKIN_JWT_SECRET || process.env.SESSION_SECRET || 'dev-secret') + ':checkin';
const SKIP_OTP = process.env.CHECKIN_SKIP_OTP !== 'false'; // TEMPORARY: on by default
// TEMPORARY switch: check-out open any time and without a check-in (CHECKIN_OPEN_CHECKOUT=true in .env)
const OPEN_CHECKOUT = process.env.CHECKIN_OPEN_CHECKOUT === 'true';
const OTP_TTL_MS = 5 * 60 * 1000;
const RESEND_MS = 30 * 1000;
const MAX_ATTEMPTS = 5;
const SESSION_HOURS = Number(process.env.CHECKIN_SESSION_HOURS) || 7; // how long the login stays valid

const isEmail = (e) => typeof e === 'string' && e.length <= 200 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
const hash = (code) => crypto.createHmac('sha256', SECRET).update(code).digest('hex');

// one-time codes live in memory (5 minutes): nothing else is needed to keep them
const otps = new Map(); // email -> { codeHash, expiresAt, attempts, lastSentAt }
setInterval(() => {
  for (const [k, v] of otps) if (v.expiresAt < Date.now()) otps.delete(k);
}, 60 * 1000).unref();

// the typo hints name other staff emails, so lookups are limited per client
const tries = new Map(); // ip -> { n, reset }
function throttled(ip) {
  const t = tries.get(ip);
  if (!t || t.reset < Date.now()) {
    tries.set(ip, { n: 1, reset: Date.now() + 60 * 1000 });
    return false;
  }
  return ++t.n > 20;
}

const router = express.Router();
const wrap = (fn) => (req, res, next) => fn(req, res).catch(next);

function auth(req, res, next) {
  const token = (req.headers.authorization || '').replace(/^Bearer /, '');
  try {
    req.user = jwt.verify(token, SECRET);
    next();
  } catch {
    res.status(401).json({ error: 'Session expired, please sign in again.' });
  }
}

const sign = (emp, email) => jwt.sign({ email, empId: emp.id }, SECRET, { expiresIn: `${SESSION_HOURS}h` });

/** The employee behind an email, or an HTTP answer (with "did you mean" emails) when it is not registered. */
async function registered(req, res, email) {
  if (!isEmail(email)) {
    res.status(400).json({ error: 'Enter a valid email address.' });
    return null;
  }
  if (throttled(req.ip)) {
    res.status(429).json({ error: 'Too many attempts. Wait a minute and try again.' });
    return null;
  }
  const emp = await findByEmail(email);
  if (!emp) {
    const suggestions = await suggestEmails(email);
    res.status(404).json({
      error: suggestions.length
        ? 'This email is not registered. Did you mean one of the emails below?'
        : 'This email is not registered. Check the spelling or ask HR to add it to your record.',
      suggestions,
    });
    return null;
  }
  return emp;
}

// 1) request OTP (or sign straight in while the OTP is switched off)
router.post('/request-otp', wrap(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const emp = await registered(req, res, email);
  if (!emp) return;
  // temporary: no OTP, the registered email alone signs in (set CHECKIN_SKIP_OTP=false to bring the code back)
  if (SKIP_OTP) return res.json({ token: sign(emp, email), email });
  const row = otps.get(email);
  if (row && Date.now() - row.lastSentAt < RESEND_MS) {
    const wait = Math.ceil((RESEND_MS - (Date.now() - row.lastSentAt)) / 1000);
    return res.status(429).json({ error: `Please wait ${wait}s before requesting another code.` });
  }
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  otps.set(email, { codeHash: hash(code), expiresAt: Date.now() + OTP_TTL_MS, attempts: 0, lastSentAt: Date.now() });
  try {
    await sendOtp(email, code);
  } catch (err) {
    console.error('[checkin] mail error:', err.message);
    return res.status(500).json({ error: 'Could not send the email. Try again later.' });
  }
  res.json({ ok: true });
}));

// 2) verify OTP
router.post('/verify-otp', wrap(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const code = String(req.body.code || '').trim();
  if (!isEmail(email) || !/^\d{6}$/.test(code)) return res.status(400).json({ error: 'Invalid email or code format.' });
  const row = otps.get(email);
  if (!row || row.expiresAt < Date.now()) return res.status(400).json({ error: 'Code expired. Request a new one.' });
  if (row.attempts >= MAX_ATTEMPTS) return res.status(429).json({ error: 'Too many attempts. Request a new code.' });
  const ok = crypto.timingSafeEqual(Buffer.from(hash(code)), Buffer.from(row.codeHash));
  if (!ok) {
    row.attempts++;
    return res.status(400).json({ error: 'Incorrect code.' });
  }
  otps.delete(email);
  const emp = await findByEmail(email);
  if (!emp) return res.status(404).json({ error: 'This email is not registered.' });
  res.json({ token: sign(emp, email), email });
}));

// What the employee can do right now (the server clock decides, never the client).
// The windows are those of the employee's work type (on-site / online, EMPLOYEES.WORK_MODE), set on the shifts screen.
async function buildState(user) {
  const { date, time, minutes } = localParts();
  const [punch, shift] = await Promise.all([dayPunches(user.empId, date), shiftOfEmployee(user.empId)]);
  const w = windows(shift, minutes);

  let inNote = '';
  if (punch.in) inNote = 'Check-in recorded for today.';
  else if (!w.checkIn) {
    inNote =
      w.beforeIn ? `Check-in opens at ${shift.inFrom}.`
      : w.dayClosed ? `Attendance is closed for today (${shift.inFrom} - ${shift.outTo}).`
      : `Check-in is closed after ${shift.inTo}.`;
  }

  let outNote = '';
  if (punch.out) outNote = 'Check-out recorded for today.';
  else if (OPEN_CHECKOUT) outNote = '';
  else if (w.dayClosed) outNote = 'Check-out is closed for today.';
  else if (!punch.in) outNote = 'Check in first.';
  else if (!w.checkOut) outNote = `Check-out opens at ${shift.outFrom}.`;

  return {
    email: user.email,
    date,
    time,
    shift: { type: shift.type, start: shift.start, end: shift.end, inFrom: shift.inFrom, inTo: shift.inTo, outFrom: shift.outFrom, outTo: shift.outTo },
    checkIn: { enabled: w.checkIn && !punch.in, done: !!punch.in, at: punch.in, note: inNote },
    checkOut: { enabled: !punch.out && (OPEN_CHECKOUT || (w.checkOut && !!punch.in)), done: !!punch.out, at: punch.out, note: outNote },
  };
}

// 3) today's state
router.get('/status', auth, wrap(async (req, res) => res.json(await buildState(req.user))));

// 4) record check-in / check-out
router.post('/', auth, wrap(async (req, res) => {
  const { type } = req.body;
  if (!['check_in', 'check_out'].includes(type)) return res.status(400).json({ error: 'Invalid action.' });
  // the employee must still be registered on this email (HR may have changed or removed it since sign-in)
  const emp = await findByEmail(req.user.email);
  if (!emp || emp.id !== req.user.empId) return res.status(401).json({ error: 'Session expired, please sign in again.' });
  const state = await buildState(req.user);
  const s = type === 'check_in' ? state.checkIn : state.checkOut;
  if (!s.enabled) return res.status(s.done ? 409 : 400).json({ error: s.note || 'Not available right now.' });
  const stored = await recordPunch(req.user.empId, type === 'check_in' ? 'I' : 'O', localStamp(now()));
  if (!stored) return res.status(409).json({ error: 'Already recorded for today.' });
  // turn the punch into the day's actual times right away (in the background: the employee does not wait for it)
  postEmployeeDay(req.user.empId, localParts().date);
  res.json(await buildState(req.user));
}));

// own error handler: these pages show { error }, the ERP handler answers { message }
router.use((err, _req, res, _next) => {
  console.error('[checkin]', err);
  res.status(500).json({ error: 'Server error.' });
});

export default router;
