export const TIMEZONE = process.env.CHECKIN_TZ || 'Asia/Riyadh';

// The check-in / check-out windows come from the employee's shift (work-shifts.js: inFrom-inTo, outFrom-outTo),
// local times (TIMEZONE) as [from, to) in minutes since midnight. Outside them the buttons are closed.
const toMin = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

export function now() {
  return new Date();
}

export function localParts(d = now()) {
  const f = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIMEZONE, hour12: false,
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  });
  const p = Object.fromEntries(f.formatToParts(d).map((x) => [x.type, x.value]));
  const hour = Number(p.hour) % 24;
  const minute = Number(p.minute);
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    hour,
    minute,
    minutes: hour * 60 + minute,
    time: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
  };
}

/** Local wall-clock time as 'YYYY-MM-DD HH:MM:SS' (what ATT_EMP stores). */
export function localStamp(d = now()) {
  const f = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIMEZONE, hour12: false,
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
  const p = Object.fromEntries(f.formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${String(Number(p.hour) % 24).padStart(2, '0')}:${p.minute}:${p.second}`;
}

/** Which buttons are open at `minutes` for this shift. */
export function windows(shift, minutes = localParts().minutes) {
  return {
    checkIn: minutes >= toMin(shift.inFrom) && minutes < toMin(shift.inTo),
    checkOut: minutes >= toMin(shift.outFrom) && minutes < toMin(shift.outTo),
    beforeIn: minutes < toMin(shift.inFrom),
    dayClosed: minutes >= toMin(shift.outTo),
  };
}
