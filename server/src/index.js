import crypto from 'node:crypto';
import express from 'express';
import cors from 'cors';
import multer from 'multer';
import ZKLib from 'node-zklib';
import { validateEmployee, validateEmployeeUpdate, parsePunchCsv, validatePunches, isValidDate, latestDate, localToday } from './validation.js';
import { getActualTimes, getDefaults, getLookups, getPostedRange, postActualTimes, summarizeLateAbsent } from './posting.js';
import { getDashboard } from './dashboard.js';
import checkinRouter from './checkin/routes.js';
import { startOnlineSweep } from './online-posting.js';
import { WORK_TYPES, employeesOfType, getShifts, saveShift, typeOfMode, validateShift } from './work-shifts.js';
import { LOOKUP_TYPES, allOptions, createValue, deleteValue, Duplicate, listTypes, listValues, typeById, updateValue, validateLookup } from './lookups.js';
import { importEmployees, templateBuffer } from './import-employees.js';
import { currentUser, login, requireAdmin, requireAuth } from './auth.js';
import { query } from './db.js';
import { Conflict, applyShift, countPunches, createEmployee, deleteEmployee, getEmployee, loadEmployees, nextEmployeeCode, updateEmployee, publicEmployee, storePunches } from './erp.js';
import { deleteHoliday, getHoliday, listHolidays, saveHoliday, validateHoliday } from './holidays.js';

const app = express();
app.use(cors());

// On-site agent (Windows service next to the ZK device) pushes punches here. It authenticates with a
// shared key (AGENT_API_KEY in .env), not a user login, so this sits before requireAuth.
// It also gets a bigger JSON limit than the rest of the API.
const sameKey = (a, b) => {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
};
app.post('/api/agent/punches', express.json({ limit: '2mb' }), async (req, res, next) => {
  try {
    const key = process.env.AGENT_API_KEY;
    if (!key || !sameKey(req.get('x-agent-key') ?? '', key)) return res.status(401).json({ message: 'مفتاح غير صحيح' });
    const v = validatePunches(req.body?.punches);
    if (v.error) return res.status(400).json({ message: v.error });
    const r = await storePunches(v.rows);
    let from = '';
    try {
      from = decodeURIComponent(req.get('x-agent-name') ?? '').slice(0, 60); // which branch / computer sent it
    } catch {
      from = '';
    }
    console.log(`agent punches${from ? ` from "${from}"` : ''}: received ${r.received}, stored ${r.stored}`);
    res.json({ received: r.received, stored: r.stored, ignored: r.received - r.stored });
  } catch (e) {
    next(e);
  }
});

app.use(express.json());
// staff web check-in at /attendance (client) -> /api/attendance (here): signs in with a registered email (Oracle), so it sits before requireAuth
app.set('trust proxy', 1);
app.use('/api/attendance', checkinRouter);
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });
const wrap = (fn) => (req, res, next) => fn(req, res).catch(next);

const nowInfo = () => {
  const d = new Date();
  return { date: localToday(), minutes: d.getHours() * 60 + d.getMinutes() };
};

// ---------- auth (ERP: ACC_USERS, password checked by AUTH_F) ----------
app.post('/api/auth/login', wrap(async (req, res) => {
  const username = String(req.body.username ?? '').trim();
  const password = String(req.body.password ?? '');
  if (!username || !password) return res.status(400).json({ message: 'أدخل اسم المستخدم وكلمة المرور' });
  const result = await login(username, password);
  if (!result) return res.status(401).json({ message: 'اسم المستخدم أو كلمة المرور غير صحيحة' });
  res.json(result);
}));
app.get('/api/auth/me', requireAuth, currentUser);
app.use('/api', requireAuth);

// A branch user only reaches employees of their own branch; admins reach everyone.
const inScope = async (req, code) => req.branch == null
  || (await query('SELECT 1 FROM EMPLOYEES WHERE EMP_ID = :id AND BRANCH_ID = :b', { id: Number(code), b: req.branch })).rows.length > 0;

// ---------- employees (ERP: EMPLOYEES, SHIFT_EMP/SHIFT_SETUP, OFFCIAL_HOLIDAY_*) ----------
// The shift times of an employee come from their work type (shifts screen), never typed per employee.
async function fillShift(body) {
  const s = (await getShifts())[typeOfMode(body.workMode)];
  return { ...body, shiftStart: s.start, shiftEnd: s.end };
}

app.get('/api/employees', wrap(async (req, res) => {
  const today = localToday();
  res.json((await loadEmployees({ from: today, to: today, today, branch: req.branch })).map(publicEmployee));
}));

app.post('/api/employees', wrap(async (req, res) => {
  const { errors, values } = validateEmployee(await fillShift(req.body), undefined, { autoCode: true });
  if (Object.keys(errors).length) return res.status(400).json({ errors });
  if (req.branch != null) values.branchId = req.branch;
  try {
    const { code } = await createEmployee(values);
    res.status(201).json({ ok: true, code });
  } catch (e) {
    if (e instanceof Conflict) return res.status(409).json({ errors: e.errors });
    throw e;
  }
}));

app.get('/api/employees/next-code', wrap(async (_req, res) => {
  res.json({ code: String(await nextEmployeeCode()) });
}));

app.get('/api/employees/template', requireAdmin, wrap(async (_req, res) => {
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.send(Buffer.from(await templateBuffer()));
}));

app.post('/api/employees/import', requireAdmin, upload.single('file'), wrap(async (req, res) => {
  if (!req.file) return res.status(400).json({ message: 'اختر ملف Excel أولًا' });
  const r = await importEmployees(req.file.buffer);
  if (r.error) return res.status(400).json({ message: r.error });
  res.json(r);
}));

app.get('/api/employees/:code(\\d+)', wrap(async (req, res) => {
  if (!(await inScope(req, req.params.code))) return res.status(404).json({ message: 'الموظف غير موجود' });
  const e = await getEmployee(req.params.code);
  if (!e) return res.status(404).json({ message: 'الموظف غير موجود' });
  res.json(e);
}));

app.put('/api/employees/:code(\\d+)', wrap(async (req, res) => {
  if (!(await inScope(req, req.params.code))) return res.status(404).json({ message: 'الموظف غير موجود' });
  const { errors, values } = validateEmployeeUpdate(await fillShift(req.body), LOOKUP_TYPES.map((t) => t.field));
  if (Object.keys(errors).length) return res.status(400).json({ errors });
  if (req.branch != null) values.branchId = req.branch;
  try {
    const r = await updateEmployee(req.params.code, values);
    if (!r.found) return res.status(404).json({ message: 'الموظف غير موجود' });
    res.json({ ok: true });
  } catch (e) {
    if (e instanceof Conflict) return res.status(409).json({ errors: e.errors });
    throw e;
  }
}));

app.delete('/api/employees/:code', wrap(async (req, res) => {
  if (!/^\d+$/.test(req.params.code)) return res.status(404).json({ message: 'الموظف غير موجود' });
  if (!(await inScope(req, req.params.code))) return res.status(404).json({ message: 'الموظف غير موجود' });
  const r = await deleteEmployee(req.params.code);
  if (!r.found) return res.status(404).json({ message: 'الموظف غير موجود' });
  if (r.blocked.length) {
    return res.status(409).json({ message: `لا يمكن حذف الموظف لوجود بيانات مرتبطة به في النظام (${r.blocked.join('، ')})` });
  }
  res.json({ ok: true });
}));

// ---------- shifts screen (on-site / online times, ATTM_WORK_SHIFT) ----------
// Any user can read them (the employee screens show the times); only the admin changes them.
app.get('/api/shifts', wrap(async (_req, res) => res.json(await getShifts())));

app.put('/api/shifts/:type', requireAdmin, wrap(async (req, res) => {
  const { type } = req.params;
  if (!Object.hasOwn(WORK_TYPES, type)) return res.status(404).json({ message: 'نوع الدوام غير موجود' });
  const { errors, values } = validateShift(req.body);
  if (Object.keys(errors).length) return res.status(400).json({ errors });
  const shift = await saveShift(type, values);
  // the ERP shift of every employee of this type follows the new start/end from today (lateness is posted from it)
  const switched = await applyShift(await employeesOfType(type), shift.start, shift.end);
  res.json({ shift, switched });
}));

// ---------- lookups / coding screens (ERP: LOOK_UP) ----------
app.get('/api/lookups/options', wrap(async (req, res) => {
  res.json(await allOptions(req.branch));
}));

app.get('/api/lookups', requireAdmin, wrap(async (_req, res) => {
  res.json(await listTypes());
}));

app.get('/api/lookups/:type', requireAdmin, wrap(async (req, res) => {
  const r = typeById(req.params.type) ? await listValues(req.params.type) : null;
  if (!r) return res.status(404).json({ message: 'نوع التكويد غير موجود' });
  res.json(r);
}));

app.post('/api/lookups/:type', requireAdmin, wrap(async (req, res) => {
  if (!typeById(req.params.type)) return res.status(404).json({ message: 'نوع التكويد غير موجود' });
  const { errors, values } = validateLookup(req.body);
  if (Object.keys(errors).length) return res.status(400).json({ errors });
  try {
    res.status(201).json(await createValue(req.params.type, values));
  } catch (e) {
    if (e instanceof Duplicate) return res.status(409).json({ errors: { nameAr: 'هذا الاسم موجود بالفعل' } });
    throw e;
  }
}));

app.put('/api/lookups/:type/:id', requireAdmin, wrap(async (req, res) => {
  if (!typeById(req.params.type) || !/^\d+$/.test(req.params.id)) return res.status(404).json({ message: 'غير موجود' });
  const { errors, values } = validateLookup(req.body);
  if (Object.keys(errors).length) return res.status(400).json({ errors });
  try {
    if (!(await updateValue(req.params.type, Number(req.params.id), values))) return res.status(404).json({ message: 'غير موجود' });
    res.json({ ok: true });
  } catch (e) {
    if (e instanceof Duplicate) return res.status(409).json({ errors: { nameAr: 'هذا الاسم موجود بالفعل' } });
    throw e;
  }
}));

app.delete('/api/lookups/:type/:id', requireAdmin, wrap(async (req, res) => {
  if (!typeById(req.params.type) || !/^\d+$/.test(req.params.id)) return res.status(404).json({ message: 'غير موجود' });
  const r = await deleteValue(req.params.type, Number(req.params.id));
  if (!r.found) return res.status(404).json({ message: 'غير موجود' });
  if (r.used) return res.status(409).json({ message: `لا يمكن الحذف: مستخدم في ${r.used} سجل` });
  res.json({ ok: true });
}));

// ---------- dashboard ----------
app.get('/api/dashboard', wrap(async (req, res) => {
  const date = req.query.date ? String(req.query.date) : '';
  if (date && (!isValidDate(date) || date > latestDate())) return res.status(400).json({ message: 'تاريخ غير صحيح' });
  res.json(await getDashboard(date, branchesFor(req, req.query.branches)));
}));

// ---------- official holidays (ERP: OFFCIAL_HOLIDAY_M / OFFCIAL_HOLIDAY_D, APEX page 260) ----------
const holidayId = (req) => (/^\d+$/.test(req.params.id) ? Number(req.params.id) : null);

app.get('/api/holidays', requireAdmin, wrap(async (_req, res) => {
  res.json(await listHolidays());
}));

app.get('/api/holidays/:id', requireAdmin, wrap(async (req, res) => {
  const h = holidayId(req) == null ? null : await getHoliday(holidayId(req));
  if (!h) return res.status(404).json({ message: 'العطلة غير موجودة' });
  res.json(h);
}));

app.post('/api/holidays', requireAdmin, wrap(async (req, res) => {
  const { errors, values } = validateHoliday(req.body);
  if (Object.keys(errors).length) return res.status(400).json({ errors });
  res.status(201).json(await saveHoliday(null, values));
}));

app.put('/api/holidays/:id', requireAdmin, wrap(async (req, res) => {
  const { errors, values } = validateHoliday(req.body);
  if (Object.keys(errors).length) return res.status(400).json({ errors });
  const r = holidayId(req) == null ? null : await saveHoliday(holidayId(req), values);
  if (!r) return res.status(404).json({ message: 'العطلة غير موجودة' });
  res.json(r);
}));

app.delete('/api/holidays/:id', requireAdmin, wrap(async (req, res) => {
  if (holidayId(req) == null || !(await deleteHoliday(holidayId(req)))) return res.status(404).json({ message: 'العطلة غير موجودة' });
  res.json({ ok: true });
}));

// ---------- punches (ERP: ATT_EMP) ----------
const pad = (n) => String(n).padStart(2, '0');
const fmtTs = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
const summary = (r) => ({ received: r.received, stored: r.stored, ignored: r.received - r.stored });

app.post('/api/punches/pull', requireAdmin, wrap(async (req, res) => {
  const ip = String(req.body.ip ?? '').trim();
  const port = Number(req.body.port);
  if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(ip) || !Number.isInteger(port) || port < 1 || port > 65535) {
    return res.status(400).json({ message: 'عنوان الجهاز أو المنفذ غير صحيح' });
  }
  const zk = new ZKLib(ip, port, 10000, 4000);
  let logs;
  try {
    await zk.createSocket();
    logs = (await zk.getAttendances()).data ?? [];
  } catch {
    return res.status(502).json({ message: 'تعذر الاتصال بالجهاز، تأكد من العنوان والمنفذ أو ارفع ملف CSV' });
  } finally {
    await zk.disconnect().catch(() => {});
  }
  const rows = logs
    .filter((l) => /^\d{1,9}$/.test(String(l.deviceUserId ?? '').trim()) && l.recordTime)
    .map((l) => ({ code: String(l.deviceUserId).trim(), ts: fmtTs(new Date(l.recordTime)) }));
  res.json(summary(await storePunches(rows)));
}));

app.post('/api/punches/upload', requireAdmin, upload.single('file'), wrap(async (req, res) => {
  if (!req.file) return res.status(400).json({ message: 'اختر ملف CSV أولًا' });
  const parsed = parsePunchCsv(req.file.buffer.toString('utf8'));
  if (parsed.error) return res.status(400).json({ message: `تم رفض الملف: ${parsed.error}` });
  res.json(summary(await storePunches(parsed.rows)));
}));

app.get('/api/punches/count', requireAdmin, wrap(async (_req, res) => {
  res.json({ total: await countPunches() });
}));

// ---------- posting actual times (APEX page 254) + reports fed from the posted rows ----------
const listOf = (v) => (v ? String(v).split(',').filter(Boolean) : []);
// Branch ids a request may see: a branch user is pinned to their own branch, an admin picks any (empty = all).
const branchesFor = (req, requested) => (req.branch != null ? [req.branch] : (Array.isArray(requested) ? requested : listOf(requested)).map(Number).filter(Number.isInteger));
const filtersFrom = (src) => ({
  from: src.from, to: src.to, depts: listOf(src.depts), jobs: listOf(src.jobs), emps: listOf(src.emps), branches: listOf(src.branches),
  workMode: ['0', '1'].includes(String(src.workMode ?? '')) ? String(src.workMode) : '',
});
const checkRange = ({ from, to }) => {
  if (!isValidDate(from) || !isValidDate(to) || from > to) return 'اختر فترة صحيحة';
  if (to > latestDate()) return 'لا يمكن اختيار تاريخ في المستقبل';
  return null;
};

app.get('/api/posting/setup', wrap(async (req, res) => {
  const today = localToday();
  res.json({
    defaults: { ...(await getDefaults()), from: today, to: today }, reportRange: await getPostedRange(), ...(await getLookups()),
    branches: (await allOptions(req.branch)).branches,
    isAdmin: req.branch == null,
  });
}));

app.post('/api/posting/post', wrap(async (req, res) => {
  const f = { from: req.body.from, to: req.body.to, depts: req.body.depts, jobs: req.body.jobs, emps: req.body.emps, branches: branchesFor(req, req.body.branches), workMode: ['0', '1'].includes(String(req.body.workMode ?? '')) ? String(req.body.workMode) : '' };
  const bad = checkRange(f);
  if (bad) return res.status(400).json({ message: bad });
  res.json(await postActualTimes(f));
}));

app.get('/api/posting/actual', wrap(async (req, res) => {
  const f = filtersFrom(req.query);
  f.branches = branchesFor(req, f.branches);
  const bad = checkRange(f);
  if (bad) return res.status(400).json({ message: bad });
  res.json(await getActualTimes(f));
}));

app.get('/api/posting/late-absent', wrap(async (req, res) => {
  const f = filtersFrom(req.query);
  f.branches = branchesFor(req, f.branches);
  const bad = checkRange(f);
  if (bad) return res.status(400).json({ message: bad });
  const today = localToday();
  const active = new Set((await loadEmployees({ from: today, to: today, today, branch: req.branch })).filter((e) => e.status === 'ACTIVE').map((e) => e.code));
  res.json(summarizeLateAbsent(await getActualTimes(f), active));
}));

app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(500).json({ message: 'حدث خطأ في الخادم' });
});

const port = Number(process.env.PORT) || 5000;
app.listen(port, () => console.log(`API on http://127.0.0.1:${port}`));
startOnlineSweep();
