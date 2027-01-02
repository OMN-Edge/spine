import { randomBytes, timingSafeEqual } from 'node:crypto';
import { getAccountsStore } from 'spine-core/store/index.js';
import { serverMac } from '../config.js';

/**
 * What a page of a clinic's app holds between two calls, signed by this server instead of kept in a session: it has no cookie here (SECURITY.md **M-62**).
 *
 * A challenge (a passkey's, or a printed key's: `recovery-proof.ts`) names its app or clinic, what it is for and the page's key, lasts five minutes and is good once. A browser's mark says that a code from the mail was typed in it once, for
 * this person and the secret they have now: with it a password is enough, so one that is copied is worth nothing without the password.
 */
const CHALLENGE_MS = 5 * 60_000;
const BROWSER_MS = 90 * 86_400_000;
const same = (a: Buffer, b: Buffer) => a.length === b.length && timingSafeEqual(a, b);

export type ChallengeFor = 'register' | 'sign-in' | 'recovery';
const challengeMac = (appId: string, what: ChallengeFor, jkt: string, head: Buffer) => serverMac(['clinic-passkey', appId, what, jkt, head.toString('hex')]);

export function newChallenge(appId: string, what: ChallengeFor, jkt: string, now = Date.now()): string {
  const until = Buffer.alloc(8);
  until.writeBigUInt64BE(BigInt(now + CHALLENGE_MS));
  const head = Buffer.concat([randomBytes(16), until]);
  return Buffer.concat([head, challengeMac(appId, what, jkt, head)]).toString('base64url');
}

/** Whether this is a challenge made here for that, still in time; true once. */
export async function takeChallenge(challenge: string, appId: string, what: ChallengeFor, jkt: string, now = Date.now()): Promise<boolean> {
  const raw = Buffer.from(challenge, 'base64url');
  if (raw.length !== 56) return false;
  const head = raw.subarray(0, 24);
  if (!same(raw.subarray(24), challengeMac(appId, what, jkt, head)) || Number(head.readBigUInt64BE(16)) <= now) return false;
  return (await getAccountsStore().maintenance.hitWindow('clinic challenge', head.toString('hex'), CHALLENGE_MS * 2, now)) === 1;
}

/** `since`: when the password it goes with was set, so a mark from before a changed password is a browser nobody knows. */
const browserMac = (personId: string, secretVersion: number, since: string, until: number) => serverMac(['clinic-browser', personId, String(secretVersion), since, String(until)]);

export function browserMark(personId: string, secretVersion: number, since: string, now = Date.now()): string {
  const until = now + BROWSER_MS;
  return `${until}.${browserMac(personId, secretVersion, since, until).toString('base64url')}`;
}
export function browserKnown(mark: unknown, personId: string, secretVersion: number, since: string, now = Date.now()): boolean {
  const m = typeof mark === 'string' ? /^(\d{13})\.([A-Za-z0-9_-]{43})$/.exec(mark) : null;
  return !!m && Number(m[1]) > now && same(Buffer.from(m[2], 'base64url'), browserMac(personId, secretVersion, since, Number(m[1])));
}
