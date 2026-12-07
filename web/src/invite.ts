/**
 * An invitation followed from a link (`/invite#<code>`) before the person has an account or has signed in: the code is kept in this browser
 * for a day, so it survives the sign-up, the confirmation of the address (whose link opens a new tab) and the sign-in, and is offered on the
 * page of people. It is forgotten once used or declined. It never goes to the server except to be used.
 */
const NAME = 'spine-invite';
const KEPT_FOR_MS = 24 * 60 * 60 * 1000;

export function keepInvite(code: string, now = Date.now()): void {
  try { localStorage.setItem(NAME, JSON.stringify({ code, at: now })); } catch { /* a private window: the code is typed */ }
}

export function pendingInvite(now = Date.now()): string | null {
  try {
    const kept = JSON.parse(localStorage.getItem(NAME) ?? 'null') as { code?: unknown; at?: unknown } | null;
    if (kept && typeof kept.code === 'string' && typeof kept.at === 'number' && now - kept.at >= 0 && now - kept.at < KEPT_FOR_MS) return kept.code;
    if (kept) localStorage.removeItem(NAME);
    return null;
  } catch { return null; }
}

export function forgetInvite(): void {
  try { localStorage.removeItem(NAME); } catch { /* nothing kept */ }
}

/**
 * That joining worked, for the page that says so. Joining reloads the keys, which makes the page of people be drawn again, so a message held
 * in the page's own state is gone before it can be read; this is kept for this tab for a short while instead, and a later visit does not show it.
 */
const JOINED = 'spine-joined';
const JOINED_FOR_MS = 60_000;

export function rememberJoined(owner: string, now = Date.now()): void {
  try { sessionStorage.setItem(JOINED, JSON.stringify({ owner, at: now })); } catch { /* the page's own state shows it, if it survives */ }
}

/** That records were just taken over, for the same reason: opening them is a change of person, and the page is drawn anew. */
const TOOK_OVER = 'spine-took-over';

export function rememberTookOver(profileId: string, now = Date.now()): void {
  try { sessionStorage.setItem(TOOK_OVER, JSON.stringify({ id: profileId, at: now })); } catch { /* the page's own state shows it, if it survives */ }
}

/** The person whose records were just taken over, or '' where none were in the last minute. */
export function tookOverRecently(now = Date.now()): string {
  try {
    const kept = JSON.parse(sessionStorage.getItem(TOOK_OVER) ?? 'null') as { id?: unknown; at?: unknown } | null;
    return kept && typeof kept.id === 'string' && typeof kept.at === 'number' && now - kept.at >= 0 && now - kept.at < JOINED_FOR_MS ? kept.id : '';
  } catch { return ''; }
}

export function recentlyTookOver(now = Date.now()): boolean {
  return tookOverRecently(now) !== '';
}

/**
 * Where the page of a person this account no longer has goes: the list, where the strip at the top says why, or, where that person's records were just
 * taken over, their new page. Taking over opens the records, and the page is drawn anew at the old address (`grant:...`) before it moves on: a slower
 * device drew it there first, and was sent to the list without being told the records are theirs now.
 */
export function whereGone(id: string, ids: string[], now = Date.now()): string {
  const moved = tookOverRecently(now);
  return moved && moved !== id && ids.includes(moved) ? `/people/${encodeURIComponent(moved)}` : '/profiles';
}

export function recentlyJoined(now = Date.now()): string {
  try {
    const kept = JSON.parse(sessionStorage.getItem(JOINED) ?? 'null') as { owner?: unknown; at?: unknown } | null;
    return kept && typeof kept.owner === 'string' && typeof kept.at === 'number' && now - kept.at >= 0 && now - kept.at < JOINED_FOR_MS ? kept.owner : '';
  } catch { return ''; }
}

