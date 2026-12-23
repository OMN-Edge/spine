import { APP_SCOPES, type AppScope } from './api/apps';
import { isChallenge, isPageKey } from './crypto/apps';

/**
 * What a clinic's app asks in the address it sends a person to (docs/integrations.md, SECURITY.md **M-61**): signing in (`/connect-app`, OAuth 2.0 with
 * PKCE) and a link for an appointment (`/app-link`). Read here, checked, and nothing else taken from it; where the person goes back to is always an
 * address the server says the app registered.
 */
export interface Request { client_id: string; redirect_uri: string; scope: AppScope[]; state?: string; nonce?: string; code_challenge: string; doctor: string | null; /** What the app asked for in `prompt` (`login`, `consent`: show the window; `unlock`: the key for its copies alone), if anything. */ prompt?: string; /** The key the app's page made for this sign-in, to seal the key for its copies of the chart to (docs/clinic-backbone.md, step 10), and the app's signature of it (`crypto/app-pin.ts`). */ page_key?: string; page_key_sig?: string;
  /**
   * A clinic sign-in's page key (docs/clinic-backbone.md, "A member's key in their Spine account"): the keys this person keeps in their account for the app's clinics
   * are made on this device and sealed to it, with a new one for `member_key` (a label the page made, for a clinic it sets up or joins). No signature: the code goes
   * only to the app's page, in the fragment, and only that page redeems it, with its PKCE verifier and its DPoP key.
   */
  member_page_key?: string; member_key?: string }

/** The app's request, from the address: null when it is not one this page can answer. */
export function requestOf(search: string): Request | null {
  const q = new URLSearchParams(search);
  const scope = (q.get('scope') ?? '').split(' ').filter(Boolean);
  const client = q.get('client_id'), back = q.get('redirect_uri'), challenge = q.get('code_challenge');
  if (q.get('response_type') !== 'code' || !client || !back || !isChallenge(challenge) || q.get('code_challenge_method') !== 'S256') return null;
  if (!scope.includes('openid') || scope.some(s => !(APP_SCOPES as readonly string[]).includes(s))) return null;
  const doctor = q.get('spine_doctor');
  const pageKey = q.get('page_key'), pageKeySig = q.get('page_key_sig'), memberKey = q.get('member_key');
  // A clinic sign-in's page key is for the member's own keys, and needs no signature; a label for a new one comes only with it.
  if (scope.includes('clinic')) {
    if (pageKeySig !== null || (pageKey !== null && !isPageKey(pageKey)) || (memberKey !== null && (pageKey === null || !/^[A-Za-z0-9_-]{22,43}$/.test(memberKey)))) return null;
    return { client_id: client, redirect_uri: back, scope: [...new Set(scope)] as AppScope[], state: q.get('state') ?? undefined, nonce: q.get('nonce') ?? undefined, code_challenge: challenge, prompt: q.get('prompt') || undefined, ...(pageKey ? { member_page_key: pageKey } : {}), ...(memberKey ? { member_key: memberKey } : {}), doctor: doctor && /^[a-z0-9]{10}$/.test(doctor) ? doctor : null };
  }
  if (memberKey !== null) return null;
  // A page key comes with the app's signature of it (64 bytes), and only with one.
  if ((pageKey !== null || pageKeySig !== null) && (!isPageKey(pageKey) || !pageKeySig || !/^[A-Za-z0-9_-]{86}$/.test(pageKeySig))) return null;
  return { client_id: client, redirect_uri: back, scope: [...new Set(scope)] as AppScope[], state: q.get('state') ?? undefined, nonce: q.get('nonce') ?? undefined, code_challenge: challenge, prompt: q.get('prompt') || undefined, ...(pageKey && pageKeySig ? { page_key: pageKey, page_key_sig: pageKeySig } : {}), doctor: doctor && /^[a-z0-9]{10}$/.test(doctor) ? doctor : null };
}

/** Whether the app asked to be answered with no window: `prompt` holds `none` (OpenID Connect Core 3.1.2.1). What else is wrong with the request is the server's to say. */
export const isSilent = (search: string): boolean => (new URLSearchParams(search).get('prompt') ?? '').split(' ').includes('none');

/** The request as the app sent it, for the server to answer: every value as text, nothing read or checked here, since what it says is the server's to judge (and to say to the app). */
export function silentBody(search: string): Record<string, string> {
  const q = new URLSearchParams(search);
  const body: Record<string, string> = {};
  for (const k of ['client_id', 'redirect_uri', 'response_type', 'scope', 'prompt', 'code_challenge', 'code_challenge_method', 'state', 'nonce']) {
    const v = q.get(k);
    if (v !== null) body[k] = v;
  }
  return body;
}

/** A clinic sign-in's answer (its code is in the fragment) with the member's sealed keys beside it, as `member_sealed`: the browser sends no fragment, so only the app's page reads it. */
export function withMemberKeys(redirect: string, memberSealed: string): string {
  const back = new URL(redirect);
  const f = new URLSearchParams(back.hash.replace(/^#/, ''));
  if (!f.has('code')) return redirect;
  f.set('member_sealed', memberSealed);
  back.hash = f.toString();
  return back.toString();
}

/** The address to send the person back to when they say no (RFC 6749 §4.1.2.1), with the issuer, as a yes has (RFC 9207). */
export const refusalTo = (r: Request, issuer: string): string => errorTo(r, issuer, 'access_denied');

/** The address to send the person back to with an error (RFC 6749 §4.1.2.1): `access_denied` when they said no, another when the request cannot be answered as asked. */
export function errorTo(r: Request, issuer: string, error: string): string {
  const back = new URL(r.redirect_uri);
  back.searchParams.set('error', error);
  if (r.state !== undefined) back.searchParams.set('state', r.state);
  back.searchParams.set('iss', issuer);
  return back.toString();
}

/** A time as the guide asks for it: ISO 8601 with its zone (`Z` or an offset), so it is never read in the browser's own zone. */
const ZONED = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

const HOUR = 3_600_000;
const BEFORE = 2 * HOUR;
const AFTER = 2 * HOUR;

export interface LinkRequest { client_id: string; redirect_uri: string; state?: string; starts: Date; ends: Date; note: string; /** The app's clinic the link is for: its address goes sealed to that clinic's drop box. */ clinic: string }

/** The app's request, from the address: an appointment from now to thirty days on, at most twelve hours long. Null for anything else. */
/** A backbone clinic's id. */
const CLINIC = /^[A-Za-z0-9_-]{16,64}$/;

export function linkRequestOf(search: string, now = Date.now()): LinkRequest | null {
  const q = new URLSearchParams(search);
  const client = q.get('client_id'), back = q.get('redirect_uri'), clinic = q.get('clinic') ?? '';
  const startsAt = q.get('starts_at') ?? '', endsAt = q.get('ends_at') ?? '';
  if (!client || !back || !CLINIC.test(clinic) || !ZONED.test(startsAt) || !ZONED.test(endsAt)) return null;
  const starts = new Date(startsAt), ends = new Date(endsAt);
  if (ends < starts || ends.getTime() - starts.getTime() > 12 * HOUR || ends.getTime() + AFTER <= now || starts.getTime() - now > 30 * 24 * HOUR) return null;
  return { client_id: client, redirect_uri: back, state: q.get('state') ?? undefined, starts, ends, note: (q.get('note') ?? '').slice(0, 200), clinic };
}

/** When the link opens and ends: the link is made with exactly this end, whenever the person gives it. */
export function windowOf(r: LinkRequest, now = Date.now()): { opens: Date | null; until: Date } {
  const until = new Date(r.ends.getTime() + AFTER);
  const opens = r.starts.getTime() - BEFORE > now ? new Date(r.starts.getTime() - BEFORE) : null;
  return { opens, until };
}

/** Where the person goes back: the app's address, with the sealed answer and the state after the `#`. */
export function backTo(r: LinkRequest, answer: { sealed: string } | { refused: true } | { error: 'invalid_request' | 'clinic_unavailable' }): string {
  const back = new URL(r.redirect_uri);
  const hash = new URLSearchParams('sealed' in answer ? { spine_link: answer.sealed } : { error: 'error' in answer ? answer.error : 'access_denied' });
  if (r.state !== undefined) hash.set('state', r.state);
  back.hash = hash.toString();
  return back.toString();
}


/** Scopes with no tick to take off: a clinic sign-in without `clinic` would be a patient's approval, which it is not, so refusing it is "Not now". */
export const fixedScope = (s: AppScope): boolean => s === 'openid' || s === 'clinic';
/** What Allow gives: what is always given, and what was left ticked. */
export const allowedScopes = (request: { scope: AppScope[] }, ticked: ReadonlySet<AppScope>): AppScope[] => request.scope.filter(s => fixedScope(s) || ticked.has(s));
/** A clinic sign-in, which leaves what the person allowed as a patient, their inbox at the app included, as it is. */
export const isStaffSignIn = (request: { scope: AppScope[] }): boolean => request.scope.includes('clinic');
