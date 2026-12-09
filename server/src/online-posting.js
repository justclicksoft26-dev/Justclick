// Keeps the actual times (EMP_IO_TIMES) of the web check-in in step with the punches (ATT_EMP) without anyone
// opening the posting screen:
//   1. after every web punch the employee's own day is posted at once (reports are current to the minute);
//   2. once a day, after the check-out window closes, every online employee is posted for that day, which is
//      what turns "no punch at all" into an absence row.
// The posting screen stays available for re-posting a period by hand. Switch off with ONLINE_AUTO_POST=false.
import { postActualTimes } from './posting.js';
import { localParts } from './checkin/slots.js';
import { getShifts, toMin } from './work-shifts.js';

// ten minutes after the online check-out window closes (shifts screen; 14:00 by default -> 14:10)
export const SWEEP_AT = 14 * 60 + 10;
export const sweepAt = (shift) => (shift?.outTo ? toMin(shift.outTo) + 10 : SWEEP_AT);
const enabled = process.env.ONLINE_AUTO_POST !== 'false';

const none = { depts: [], jobs: [], emps: [], branches: [] };

/** Posts one employee for one day. Never throws: a punch must be stored even when the posting fails. */
export async function postEmployeeDay(empId, date) {
  if (!enabled) return null;
  try {
    return await postActualTimes({ ...none, emps: [String(empId)], from: date, to: date });
  } catch (e) {
    console.error(`[online-posting] employee ${empId} ${date}:`, e.message);
    return null;
  }
}

/** Posts every online employee for one day. */
export async function postOnlineDay(date) {
  const r = await postActualTimes({ ...none, from: date, to: date, workMode: '1' });
  console.log(`[online-posting] ${date}: posted ${r.posted} of ${r.employees}, skipped ${r.skipped.length}`);
  return r;
}

/** True when the daily sweep is due: the clock is past SWEEP_AT and today has not been swept yet. */
export const sweepDue = (minutes, date, lastSweep, at = SWEEP_AT) => minutes >= at && lastSweep !== date;

let timer;

export function startOnlineSweep() {
  if (!enabled || timer) return;
  let last = null;
  let running = false;
  timer = setInterval(async () => {
    const { minutes, date } = localParts();
    if (running) return;
    running = true;
    try {
      if (!sweepDue(minutes, date, last, sweepAt((await getShifts()).ONLINE))) return;
      await postOnlineDay(date);
      last = date;
    } catch (e) {
      console.error('[online-posting] daily sweep failed, will retry:', e.message);
    } finally {
      running = false;
    }
  }, 60 * 1000);
  timer.unref();
}
