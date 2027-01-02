import { randomBytes } from 'node:crypto';
import { getAccountsStore } from 'spine-core/store/index.js';
import { browserMark } from '../../backbone/challenge.js';
import { hashPassword } from '../../identity/index.js';
import { keepKey, pageKey, type PageKey } from './dpop.js';

interface Injector { inject(o: Record<string, unknown>): Promise<{ statusCode: number; body: string; json(): any }> } // eslint-disable-line @typescript-eslint/no-explicit-any

const passwords = new Map<string, string>();
let from = 0;

/**
 * Someone of a clinic signed in inside its app, as their page does it (SECURITY.md M-62): a person of this app with a password, made the first time they are named, and then the real
 * sign-in, on a browser it knows. The session's calls are proved by `auth`. How a person begins, with a code from the mail, is `clinic-people.test.ts`'s.
 */
export async function signInStaff(app: Injector, appId: string, email: string, key: PageKey = pageKey()) {
  const people = getAccountsStore().clinicPeople;
  const known = `${appId}\n${email}`;
  let person = await people.byEmail(appId, email);
  if (!person || !passwords.has(known)) {
    const auth = randomBytes(32).toString('base64url'), created_at = new Date().toISOString();
    person ??= await people.create({ id: randomBytes(16).toString('base64url'), app_id: appId, email, name: email.split('@')[0]!, language: null, created_at });
    await people.addWay(person!.id, person!.secret_version, { id: randomBytes(16).toString('base64url'), kind: 'password', wrapped: randomBytes(72).toString('base64url'), name: '', public_key: null, transports: null, auth_hash: await hashPassword(auth), kdf_salt: randomBytes(16).toString('base64url'), kdf_params: JSON.stringify({ alg: 'argon2id13', ops: 3, memKiB: 65536 }), created_at });
    passwords.set(known, auth);
  }
  const url = '/api/backbone/people/sign-in/password';
  from += 1;
  const way = (await people.ways(person!.id)).find(w => w.kind === 'password')!;
  const res = await app.inject({ method: 'POST', url, headers: { dpop: key.proof('POST', url), 'x-forwarded-for': `10.77.${from >> 8}.${from & 255}` }, payload: { client_id: appId, email, auth: passwords.get(known), browser: browserMark(person!.id, person!.secret_version, way.created_at) } });
  if (res.statusCode !== 200) throw new Error(`${email} could not sign in: ${res.statusCode} ${res.body}`);
  const body = res.json() as { session: string; id_token: string };
  keepKey(body.session, key);
  return { session: body.session, key, person: person!, claims: JSON.parse(Buffer.from(body.id_token.split('.')[1]!, 'base64url').toString()) as Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
}
