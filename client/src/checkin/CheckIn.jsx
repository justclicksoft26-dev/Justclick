import { useEffect, useState } from 'react';
import './checkin.css';
import { TEXT, initialLang, saveLang, say } from './i18n.js';

// Staff web check-in, shown at /attendance. Talks to /api/attendance (public OTP login, separate from the ERP login).
const BASE = import.meta.env.VITE_API_URL ?? '';
const KEY = 'checkin_token';
const getToken = () => sessionStorage.getItem(KEY);
const setToken = (t) => (t ? sessionStorage.setItem(KEY, t) : sessionStorage.removeItem(KEY));

async function call(path, { method = 'GET', body } = {}) {
  const token = getToken();
  let res;
  try {
    res = await fetch(`${BASE}/api/attendance${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw Object.assign(new Error('Cannot reach the server'), { status: 0, code: 'NETWORK' });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || 'Request failed'), { status: res.status, code: data.code, params: data.params, suggestions: data.suggestions ?? [] });
  return data;
}

function Login({ onSuccess, t }) {
  const [step, setStep] = useState('email'); // email | otp
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState(null);
  const [info, setInfo] = useState(null); // the email the code went to
  const [suggestions, setSuggestions] = useState([]);
  const [loading, setLoading] = useState(false);

  async function sendCode(e) {
    e?.preventDefault();
    setError(null);
    setInfo(null);
    setSuggestions([]);
    const clean = email.trim().toLowerCase();
    setLoading(true);
    try {
      const r = await call('/request-otp', { method: 'POST', body: { email: clean } });
      if (r.token) return onSuccess(r.token); // server has OTP turned off: signed in directly
      setEmail(clean);
      setStep('otp');
      setInfo(clean);
    } catch (err) {
      setError(err);
      setSuggestions(err.suggestions ?? []);
    } finally {
      setLoading(false);
    }
  }

  async function verify(e) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const r = await call('/verify-otp', { method: 'POST', body: { email, code } });
      onSuccess(r.token);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }

  return (
    <>
      <h1>{t.title}</h1>
      <p className="ck-muted">{t.subtitle}</p>
      <p className="ck-muted">{t.hours}</p>
      {step === 'email' ? (
        <form onSubmit={sendCode}>
          <label htmlFor="ck-email">{t.email}</label>
          <input id="ck-email" className="ck-ltr" type="email" placeholder="name@horizon.sch.sa" value={email} onChange={(e) => { setEmail(e.target.value); setSuggestions([]); }} autoFocus required />
          {error && <div className="ck-alert error">{say(t, error)}</div>}
          {suggestions.length > 0 && (
            <div className="ck-tip" role="note">
              <b>{t.tipTitle}</b> {t.tipBody}
              {suggestions.map((m) => (
                <button key={m} type="button" className="ck-suggest" title={t.tipUse} onClick={() => { setEmail(m); setSuggestions([]); setError(null); }}>{m}</button>
              ))}
            </div>
          )}
          <button className="ck-btn primary" disabled={loading}>{loading ? t.signingIn : t.signIn}</button>
        </form>
      ) : (
        <form onSubmit={verify}>
          {info && <div className="ck-alert info">{t.codeSent(info)}</div>}
          <label htmlFor="ck-code">{t.code}</label>
          <input id="ck-code" className="ck-otp" inputMode="numeric" maxLength={6} placeholder="------" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} autoFocus required />
          {error && <div className="ck-alert error">{say(t, error)}</div>}
          <button className="ck-btn primary" disabled={loading || code.length !== 6}>{loading ? t.verifying : t.verify}</button>
          <div className="ck-row">
            <button type="button" className="ck-link" onClick={sendCode} disabled={loading}>{t.resend}</button>
            <button type="button" className="ck-link" onClick={() => { setStep('email'); setCode(''); setError(null); }}>{t.changeEmail}</button>
          </div>
        </form>
      )}
    </>
  );
}

function Today({ onLogout, t }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  async function load() {
    try {
      setData(await call('/status'));
    } catch (err) {
      if (err.status === 401) return onLogout();
      setError(err);
    }
  }

  useEffect(() => {
    load();
    const t = setInterval(load, 30000); // keep the buttons in sync with the clock
    return () => clearInterval(t);
  }, []);

  async function submit(type) {
    setError(null);
    setMessage('');
    setBusy(true);
    try {
      setData(await call('/', { method: 'POST', body: { type } }));
      setMessage(type === 'check_in' ? 'in' : 'out');
    } catch (err) {
      if (err.status === 401) return onLogout();
      setError(err);
      await load();
    } finally {
      setBusy(false);
    }
  }

  if (!data) return <p className="ck-muted">{error ? say(t, error) : t.loading}</p>;
  const { checkIn, checkOut } = data;

  return (
    <>
      <div className="ck-top">
        <div>
          <h1>{t.attendance}</h1>
          <p className="ck-muted"><bdi dir="ltr">{data.email}</bdi><br /><bdi dir="ltr">{data.date} - {data.time}</bdi></p>
        </div>
        <button className="ck-link" onClick={onLogout}>{t.signOut}</button>
      </div>
      <div className="ck-actions">
        <div>
          <button className="ck-btn in" disabled={!checkIn.enabled || busy} onClick={() => submit('check_in')}>{t.checkIn} {checkIn.done && <bdi dir="ltr">- {checkIn.at}</bdi>}</button>
          {checkIn.note && <p className="ck-hint">{say(t, { code: checkIn.code, message: checkIn.note })}</p>}
        </div>
        <div>
          <button className="ck-btn out" disabled={!checkOut.enabled || busy} onClick={() => submit('check_out')}>{t.checkOut} {checkOut.done && <bdi dir="ltr">- {checkOut.at}</bdi>}</button>
          {checkOut.note && <p className="ck-hint">{say(t, { code: checkOut.code, message: checkOut.note })}</p>}
        </div>
      </div>
      <p className="ck-muted">{t.todayHours}</p>
      {message && <div className="ck-alert success">{message === 'in' ? t.inOk : t.outOk}</div>}
      {error && <div className="ck-alert error">{say(t, error)}</div>}
    </>
  );
}

export default function CheckIn() {
  const [authed, setAuthed] = useState(!!getToken());
  const [lang, setLang] = useState(initialLang);
  const t = TEXT[lang];
  useEffect(() => { document.title = t.attendance; }, [t]);
  const toggle = () => { const next = lang === 'ar' ? 'en' : 'ar'; saveLang(next); setLang(next); };
  return (
    <div className="ck-shell" dir={lang === 'ar' ? 'rtl' : 'ltr'} lang={lang}>
      <div className="ck-card">
        <button type="button" className="ck-lang" onClick={toggle}>{t.switchTo}</button>
        {authed
          ? <Today t={t} onLogout={() => { setToken(null); setAuthed(false); }} />
          : <Login t={t} onSuccess={(tok) => { setToken(tok); setAuthed(true); }} />}
      </div>
    </div>
  );
}
