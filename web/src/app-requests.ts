import { APP_SCOPES, type AppScope } from './api/apps';
import { isChallenge } from './crypto/apps';

/**
 * What a clinic's app asks in the address it sends a person to (docs/integrations.md, SECURITY.md **M-61**): signing in (`/connect-app`, OAuth 2.0 with
 * PKCE) and a link for an appointment (`/app-link`). Read here, checked, and nothing else taken from it; where the person goes back to is always an
 * address the server says the app registered.
 */
export interface Request { client_id: string; redirect_uri: string; scope: AppScope[]; state?: string; nonce?: string; code_challenge: string; doctor: string | null }

/** The app's request, from the address: null when it is not one this page can answer. */
export function requestOf(search: string): Request | null {
  const q = new URLSearchParams(search);
  const scope = (q.get('scope') ?? '').split(' ').filter(Boolean);
  const client = q.get('client_id'), back = q.get('redirect_uri'), challenge = q.get('code_challenge');
  if (q.get('response_type') !== 'code' || !client || !back || !isChallenge(challenge) || q.get('code_challenge_method') !== 'S256') return null;
  if (!scope.includes('openid') || scope.some(s => !(APP_SCOPES as readonly string[]).includes(s))) return null;
  const doctor = q.get('spine_doctor');
  return { client_id: client, redirect_uri: back, scope: [...new Set(scope)] as AppScope[], state: q.get('state') ?? undefined, nonce: q.get('nonce') ?? undefined, code_challenge: challenge, doctor: doctor && /^[a-z0-9]{10}$/.test(doctor) ? doctor : null };
}

/** The address to send the person back to when they say no (RFC 6749 §4.1.2.1). */
export function refusalTo(r: Request): string {
  const back = new URL(r.redirect_uri);
  back.searchParams.set('error', 'access_denied');
  if (r.state !== undefined) back.searchParams.set('state', r.state);
  return back.toString();
}

const HOUR = 3_600_000;
const BEFORE = 2 * HOUR;
const AFTER = 2 * HOUR;

export interface LinkRequest { client_id: string; redirect_uri: string; state?: string; starts: Date; ends: Date; note: string }

/** The app's request, from the address: an appointment from now to thirty days on, at most twelve hours long. Null for anything else. */
export function linkRequestOf(search: string, now = Date.now()): LinkRequest | null {
  const q = new URLSearchParams(search);
  const client = q.get('client_id'), back = q.get('redirect_uri');
  const starts = new Date(q.get('starts_at') ?? ''), ends = new Date(q.get('ends_at') ?? q.get('starts_at') ?? '');
  if (!client || !back || Number.isNaN(starts.getTime()) || Number.isNaN(ends.getTime())) return null;
  if (ends < starts || ends.getTime() - starts.getTime() > 12 * HOUR || ends.getTime() + AFTER <= now || starts.getTime() - now > 29 * 24 * HOUR) return null;
  return { client_id: client, redirect_uri: back, state: q.get('state') ?? undefined, starts, ends, note: (q.get('note') ?? '').slice(0, 200) };
}

/** When the link opens and ends, and how many hours it lives from now (what a link is made with). */
export function windowOf(r: LinkRequest, now = Date.now()): { opens: Date | null; until: Date; hours: number } {
  const until = new Date(r.ends.getTime() + AFTER);
  const opens = r.starts.getTime() - BEFORE > now ? new Date(r.starts.getTime() - BEFORE) : null;
  return { opens, until, hours: Math.min(720, Math.max(1, Math.ceil((until.getTime() - now) / HOUR))) };
}

/** Where the person goes back: the app's address, with the sealed answer and the state after the `#`. */
export function backTo(r: LinkRequest, answer: { sealed: string } | { refused: true }): string {
  const back = new URL(r.redirect_uri);
  const hash = new URLSearchParams('sealed' in answer ? { spine_link: answer.sealed } : { error: 'access_denied' });
  if (r.state !== undefined) hash.set('state', r.state);
  back.hash = hash.toString();
  return back.toString();
}

