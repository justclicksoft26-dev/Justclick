// Web check-in for staff: registered email -> (OTP) -> Check in / Check out.
// Every error and note carries a `code` (and `params`) so the page can show it in the user's language.
// Mounted at /api/attendance BEFORE the ERP's requireAuth: these users sign in with the OTP, not the ERP login.
import crypto from 'node:crypto';
import express from 'express';
import jwt from 'jsonwebtoken';
import { getDb } from '../mongo.js';
import { sendOtp } from './mailer.js';
import { localParts, now, windows } from './slots.js';
import { isRegistered, suggestEmails } from './registry.js';

// separate secret so a check-in token can never be used as an ERP session
const SECRET = (process.env.CHECKIN_JWT_SECRET || process.env.SESSION_SECRET || 'dev-secret') + ':checkin';
const SKIP_OTP = process.env.CHECKIN_SKIP_OTP !== 'false'; // TEMPORARY: on by default
// TEMPORARY switch: check-out open any time and without a check-in (CHECKIN_OPEN_CHECKOUT=true in .env)
const OPEN_CHECKOUT = process.env.CHECKIN_OPEN_CHECKOUT === 'true';
const OTP_TTL_MS = 5 * 60 * 1000;
const RESEND_MS = 30 * 1000;
const MAX_ATTEMPTS = 5;
const SESSION_HOURS = Number(process.env.CHECKIN_SESSION_HOURS) || 7; // how long the OTP login stays valid

// the email only has to look like one: the registered list (employees) decides who may sign in
const isValidEmail = (e) => typeof e === 'string' && e.length <= 200 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
const hash = (code) => crypto.createHmac('sha256', SECRET).update(code).digest('hex');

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

const fail = (res, status, code, error, extra = {}) => res.status(status).json({ error, code, ...extra });

const router = express.Router();
const wrap = (fn) => (req, res, next) => fn(req, res).catch(next);

function auth(req, res, next) {
  const token = (req.headers.authorization || '').replace(/^Bearer /, '');
  try {
    req.user = jwt.verify(token, SECRET);
    next();
  } catch {
    fail(res, 401, 'SESSION_EXPIRED', 'Session expired, please sign in again.');
  }
}

// 1) request OTP
router.post('/request-otp', wrap(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  if (!isValidEmail(email)) return fail(res, 400, 'BAD_EMAIL', 'Enter a valid email address.');
  if (throttled(req.ip)) return fail(res, 429, 'TOO_MANY', 'Too many attempts. Wait a minute and try again.');
  if (!(await isRegistered(email))) {
    const suggestions = await suggestEmails(email);
    return fail(res, 404, 'NOT_REGISTERED', suggestions.length
      ? 'This email is not registered. Did you mean one of the emails below?'
      : 'This email is not registered. Check the spelling or ask HR to add it to your record.', { suggestions });
  }
  // temporary: no OTP, the email alone signs in (set CHECKIN_SKIP_OTP=false to bring the code back)
  if (SKIP_OTP) return res.json({ token: jwt.sign({ email }, SECRET, { expiresIn: `${SESSION_HOURS}h` }), email });
  const otps = (await getDb()).collection('otps');
  const row = await otps.findOne({ email });
  if (row && Date.now() - row.lastSentAt.getTime() < RESEND_MS) {
    const wait = Math.ceil((RESEND_MS - (Date.now() - row.lastSentAt.getTime())) / 1000);
    return fail(res, 429, 'WAIT_CODE', `Please wait ${wait}s before requesting another code.`, { params: { wait } });
  }
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  await otps.updateOne(
    { email },
    { $set: { codeHash: hash(code), expiresAt: new Date(Date.now() + OTP_TTL_MS), attempts: 0, lastSentAt: new Date() } },
    { upsert: true },
  );
  try {
    await sendOtp(email, code);
  } catch (err) {
    console.error('[checkin] mail error:', err.message);
    return fail(res, 500, 'MAIL_FAILED', 'Could not send the email. Try again later.');
  }
  res.json({ ok: true });
}));

// 2) verify OTP
router.post('/verify-otp', wrap(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const code = String(req.body.code || '').trim();
  if (!isValidEmail(email) || !/^\d{6}$/.test(code)) return fail(res, 400, 'BAD_CODE_FORMAT', 'Invalid email or code format.');
  const otps = (await getDb()).collection('otps');
  const row = await otps.findOne({ email });
  if (!row || row.expiresAt.getTime() < Date.now()) return fail(res, 400, 'CODE_EXPIRED', 'Code expired. Request a new one.');
  if (row.attempts >= MAX_ATTEMPTS) return fail(res, 429, 'CODE_ATTEMPTS', 'Too many attempts. Request a new code.');
  const ok = crypto.timingSafeEqual(Buffer.from(hash(code)), Buffer.from(row.codeHash));
  if (!ok) {
    await otps.updateOne({ email }, { $inc: { attempts: 1 } });
    return fail(res, 400, 'CODE_WRONG', 'Incorrect code.');
  }
  await otps.deleteOne({ email });
  res.json({ token: jwt.sign({ email }, SECRET, { expiresIn: `${SESSION_HOURS}h` }), email });
}));

// What the employee can do right now (the server clock decides, never the client)
async function buildState(email) {
  const { date, time, minutes } = localParts();
  const logs = await (await getDb()).collection('attendance_logs').find({ email, date }).toArray();
  const inLog = logs.find((l) => l.type === 'check_in');
  const outLog = logs.find((l) => l.type === 'check_out');
  const w = windows(minutes);

  let inNote = '';
  let inCode = '';
  if (inLog) [inCode, inNote] = ['IN_DONE', 'Check-in recorded for today.'];
  else if (!w.checkIn) {
    [inCode, inNote] =
      minutes < 6 * 60 ? ['IN_OPENS', 'Check-in opens at 6:00 AM.']
      : minutes >= 14 * 60 ? ['IN_DAY_CLOSED', 'Attendance is closed for today (6:00 AM - 2:00 PM).']
      : ['IN_CLOSED', 'Check-in is closed after 1:00 PM.'];
  }

  let outNote = '';
  let outCode = '';
  if (outLog) [outCode, outNote] = ['OUT_DONE', 'Check-out recorded for today.'];
  else if (OPEN_CHECKOUT) outNote = '';
  else if (minutes >= 14 * 60) [outCode, outNote] = ['OUT_DAY_CLOSED', 'Check-out is closed for today.'];
  else if (!inLog) [outCode, outNote] = ['OUT_FIRST', 'Check in first.'];
  else if (!w.checkOut) [outCode, outNote] = ['OUT_OPENS', 'Check-out opens at 1:30 PM.'];

  return {
    email,
    date,
    time,
    checkIn: { enabled: w.checkIn && !inLog, done: !!inLog, at: inLog ? localParts(inLog.recordedAt).time : null, note: inNote, code: inCode },
    checkOut: { enabled: !outLog && (OPEN_CHECKOUT || (w.checkOut && !!inLog)), done: !!outLog, at: outLog ? localParts(outLog.recordedAt).time : null, note: outNote, code: outCode },
  };
}

// 3) today's state
router.get('/status', auth, wrap(async (req, res) => res.json(await buildState(req.user.email))));

// 4) record check-in / check-out
router.post('/', auth, wrap(async (req, res) => {
  const { type } = req.body;
  if (!['check_in', 'check_out'].includes(type)) return fail(res, 400, 'BAD_ACTION', 'Invalid action.');
  // HR may have removed the email since sign-in
  if (!(await isRegistered(req.user.email))) return fail(res, 401, 'SESSION_EXPIRED', 'Session expired, please sign in again.');
  const state = await buildState(req.user.email);
  const s = type === 'check_in' ? state.checkIn : state.checkOut;
  if (!s.enabled) return fail(res, s.done ? 409 : 400, s.code || 'NOT_AVAILABLE', s.note || 'Not available right now.');
  const db = await getDb();
  try {
    await db.collection('attendance_logs').insertOne({
      email: req.user.email,
      date: state.date,
      type,
      recordedAt: now(),
      ip: req.ip,
      userAgent: req.headers['user-agent'] || '',
    });
  } catch (err) {
    if (err.code === 11000) return fail(res, 409, 'ALREADY', 'Already recorded for today.');
    throw err;
  }
  res.json(await buildState(req.user.email));
}));

// own error handler: these pages show { error }, the ERP handler answers { message }
router.use((err, _req, res, _next) => {
  console.error('[checkin]', err);
  fail(res, 500, 'SERVER', 'Server error.');
});

export default router;
