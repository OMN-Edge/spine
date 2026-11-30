import { getAccountsStore } from 'spine-core/store/index.js';
import { adminEmails } from '../config.js';

/**
 * When the people who answer are within their hours (DESIGN-10 section 5): each person's days, start and end in their own time zone. What the person who
 * writes is told is worked out from all of them ("A person reads it today", or the next hour anyone starts), and the notices to the people who answer
 * read the same values, so the two never disagree.
 */
export interface Hours { days: string; from: number; to: number; zone: string }
export const DEFAULT_HOURS = { days: '1111111', from: 480, to: 1080 };

const formats = new Map<string, Intl.DateTimeFormat>();
/** The day of the week (Monday 0), the minute of the day and the date, where `zone` is. */
export function localParts(at: Date, zone: string): { dow: number; minute: number; day: string } {
  let f = formats.get(zone);
  if (!f) {
    try { f = new Intl.DateTimeFormat('en-GB', { timeZone: zone, weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }); }
    catch { f = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }); }
    formats.set(zone, f);
  }
  const p = Object.fromEntries(f.formatToParts(at).map(x => [x.type, x.value]));
  return { dow: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(p.weekday!), minute: Number(p.hour) * 60 + Number(p.minute), day: `${p.year}-${p.month}-${p.day}` };
}

export const within = (h: Hours, at: Date): boolean => {
  const l = localParts(at, h.zone);
  return h.days[l.dow] === '1' && l.minute >= h.from && l.minute < h.to;
};

/** Whether someone is within their hours now, and if not, the next moment someone's day starts (within eight days), to the minute. */
export function nextReader(all: Hours[], at: Date): { now: boolean; next: Date | null } {
  if (all.length === 0) return { now: false, next: null };
  if (all.some(h => within(h, at))) return { now: true, next: at };
  const step = 5 * 60_000;
  let t = Math.ceil(at.getTime() / step) * step;
  const end = at.getTime() + 8 * 86_400_000;
  for (; t <= end; t += step) {
    if (all.some(h => within(h, new Date(t)))) {
      // Back to the minute it started.
      let s = t;
      while (s - 60_000 > at.getTime() && all.some(h => within(h, new Date(s - 60_000)))) s -= 60_000;
      return { now: false, next: new Date(s) };
    }
  }
  return { now: false, next: null };
}

/** The hours of everyone who answers: the people with the support job and the administrators, each in their own zone. */
export async function answerersHours(admins: Set<string> = adminEmails()): Promise<Hours[]> {
  const store = getAccountsStore();
  const out: Hours[] = [];
  const seen = new Set<string>();
  for (const row of await store.staff.list()) {
    const user = await store.users.findById(row.user_id);
    if (!user) continue;
    seen.add(user.id);
    if (row.support || admins.has(user.email.toLowerCase())) out.push({ days: row.notice_days, from: row.notice_from, to: row.notice_to, zone: user.time_zone || 'UTC' });
  }
  for (const email of admins) {
    const user = await store.users.findByEmail(email);
    if (user && !seen.has(user.id)) out.push({ ...DEFAULT_HOURS, zone: user.time_zone || 'UTC' });
  }
  return out;
}
