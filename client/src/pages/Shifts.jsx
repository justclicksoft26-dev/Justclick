import { useEffect, useState } from 'react';
import Loading from '../Loading.jsx';
import { api, getShifts, WORK_TYPE_TONE } from '../api.js';
import { Alert, Badge, Field, Icon, PageHeader, Spinner, notify, useConfirm } from '../components/ui.jsx';

// Shift times of each work type (on-site / online). Every employee follows the times of their type.
const TYPES = [
  { type: 'ONSITE', title: 'الدوام الحضوري', note: 'يُطبَّق على دوام الموظفين الحضوريين في النظام (بصمة الجهاز)، وعلى تسجيلهم من صفحة الحضور الإلكتروني إن استخدموها.' },
  { type: 'ONLINE', title: 'الدوام الأونلاين', note: 'يُطبَّق على دوام الموظفين الأونلاين في النظام، وعلى صفحة الحضور الإلكتروني: فترات فتح زر الحضور والانصراف. التأخير يُحسب من بداية الدوام عند ترحيل المواعيد الفعلية.' },
];

function ShiftCard({ meta, shift, onSaved }) {
  const [form, setForm] = useState(shift);
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const [confirm, confirmNode] = useConfirm();
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  const changed = ['start', 'end', 'inFrom', 'inTo', 'outFrom', 'outTo'].some((k) => form[k] !== shift[k]);

  async function save(e) {
    e.preventDefault();
    const timesChanged = form.start !== shift.start || form.end !== shift.end;
    if (timesChanged) {
      const ok = await confirm({
        title: 'تغيير مواعيد الدوام',
        message: `سيتم تغيير دوام كل موظفي «${shift.name}» إلى ${form.start} - ${form.end} اعتبارًا من اليوم (الدوام السابق يبقى للفترات الماضية). أعد ترحيل المواعيد الفعلية بعد الحفظ.`,
        confirmText: 'حفظ وتطبيق',
      });
      if (!ok) return;
    }
    setBusy(true);
    setErrors({});
    try {
      const r = await api(`/api/shifts/${meta.type}`, { method: 'PUT', body: form });
      notify(r.switched ? `تم الحفظ، وتغيّر دوام ${r.switched} موظف` : 'تم حفظ المواعيد');
      onSaved(r.shift);
    } catch (err) {
      setErrors(err.errors ?? {});
      if (!err.errors) notify(err.message, 'danger');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card" onSubmit={save} noValidate>
      <div className="card-title"><Icon name="clock" />{meta.title} <Badge tone={WORK_TYPE_TONE[meta.type]}>{shift.name}</Badge></div>
      <p className="card-sub">{meta.note}</p>
      <div className="form-section">مواعيد الدوام (يُحسب التأخير من البداية)</div>
      <div className="grid">
        <Field label="بداية الدوام" error={errors.start}><input type="time" value={form.start} onChange={set('start')} /></Field>
        <Field label="نهاية الدوام" error={errors.end}><input type="time" value={form.end} onChange={set('end')} /></Field>
      </div>
      <div className="form-section">تسجيل الحضور الإلكتروني</div>
      <div className="grid">
        <Field label="يفتح الحضور" error={errors.inFrom}><input type="time" value={form.inFrom} onChange={set('inFrom')} /></Field>
        <Field label="يُغلق الحضور" error={errors.inTo}><input type="time" value={form.inTo} onChange={set('inTo')} /></Field>
        <Field label="يفتح الانصراف" error={errors.outFrom}><input type="time" value={form.outFrom} onChange={set('outFrom')} /></Field>
        <Field label="يُغلق الانصراف (نهاية اليوم)" error={errors.outTo}><input type="time" value={form.outTo} onChange={set('outTo')} /></Field>
      </div>
      <div className="form-actions">
        <button className="btn" disabled={busy || !changed}>{busy ? <Spinner /> : <Icon name="check" size={16} />}حفظ</button>
        {changed && <button type="button" className="btn ghost" onClick={() => { setForm(shift); setErrors({}); }}>تراجع</button>}
      </div>
      {confirmNode}
    </form>
  );
}

export default function Shifts() {
  const [shifts, setShifts] = useState(null);
  const [msg, setMsg] = useState('');
  useEffect(() => { getShifts(true).then(setShifts).catch((e) => setMsg(e.message)); }, []);

  if (!shifts) return msg ? <Alert tone="danger">{msg}</Alert> : <Loading />;
  return (
    <>
      <PageHeader title="مواعيد الورديات" subtitle="مواعيد الدوام الحضوري والأونلاين؛ كل موظف يتبع مواعيد نوع دوامه المحدد في شاشة الموظفين" />
      {TYPES.map((m) => (
        <ShiftCard
          key={`${m.type}-${shifts[m.type].updatedAt}`}
          meta={m}
          shift={shifts[m.type]}
          onSaved={(s) => { setShifts({ ...shifts, [m.type]: s }); getShifts(true).catch(() => {}); }}
        />
      ))}
    </>
  );
}
