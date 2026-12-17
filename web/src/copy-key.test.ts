import { describe, it, expect } from 'vitest';
import { createAccountKeys } from './crypto/keys';
import { sodium, toB64, fromB64 } from './crypto/sodium';
import { copyKeyFor, sealForApp } from './crypto/apps';
import { requestOf } from './app-requests';
import { rememberable } from './remembered';
import { copyKeyParts, unlockable, unlockRedirect, type UnlockDeps } from './copy-key';

/**
 * The key for a clinic app's copies of a patient's chart (docs/clinic-backbone.md, step 10; SECURITY.md M-62), played from the app's side: its page makes a key
 * for the sign-in, the device makes the patient's key from the account and seals its seed to that page, and tells the app the public half; the app's server,
 * which passes the sealed seed on, cannot open it. Every key and name is invented.
 */
const FAST = { alg: 'argon2id13' as const, ops: 2, memKiB: 19456 };
const account = async () => (await createAccountKeys('a long enough master password', FAST)).unlocked;
const BACK = 'https://clinic-app.example/after-spine';
/** App ids as Spine makes them: 22 characters of base64url. */
const APP1 = 'ClinicaExempluApp00001';
const APP2 = 'ClinicaAltaApp00000002';
const CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';

async function appAndPage() {
  const s = await sodium();
  const box = s.crypto_box_keypair();
  const page = s.crypto_box_keypair();
  return {
    s, app: { id: APP1, box_key: toB64(s, box.publicKey) }, pageKey: toB64(s, page.publicKey),
    /** The app's server, opening what the device sealed to it, as the guide says. */
    signedIn: (sealed: string) => {
      const outer = JSON.parse(s.to_string(fromB64(s, sealed))) as { from: string; box: string };
      const all = fromB64(s, outer.box);
      return JSON.parse(s.to_string(s.crypto_box_open_easy(all.slice(s.crypto_box_NONCEBYTES), all.slice(0, s.crypto_box_NONCEBYTES), fromB64(s, outer.from), box.privateKey))) as { copy_key?: { public_key: string; version: number; page_key: string } };
    },
    /** The app's page, opening the seed sealed to it. */
    opened: (pageSealed: string) => s.crypto_box_seal_open(fromB64(s, pageSealed), page.publicKey, page.privateKey),
    other: s.crypto_box_keypair(),
  };
}

describe('the key for an app’s copies of the chart', () => {
  it('is the same on every device of the account, another for each app and each version, and never the key that seals to the app', async () => {
    const sofia = await account();
    const a = await copyKeyFor(sofia, APP1, 1);
    expect((await copyKeyFor({ ...sofia, privateKey: sofia.privateKey.slice() }, APP1, 1)).publicKey).toBe(a.publicKey);
    expect((await copyKeyFor(sofia, APP2, 1)).publicKey).not.toBe(a.publicKey);
    expect((await copyKeyFor(sofia, APP1, 2)).publicKey).not.toBe(a.publicKey);
    expect((await copyKeyFor(await account(), APP1, 1)).publicKey).not.toBe(a.publicKey);
    const w = await appAndPage();
    const sealed = await sealForApp(sofia, w.app, { v: 1, at: '2026-12-17T09:00:00.000Z', client_id: APP1, nonce: null });
    expect(JSON.parse(w.s.to_string(fromB64(w.s, sealed))).from).not.toBe(a.publicKey);
  });

  it('reaches the page that asked, which alone opens it, and the app learns only its public half', async () => {
    const sofia = await account();
    const w = await appAndPage();
    const parts = await copyKeyParts(sofia, APP1, w.pageKey, 3);
    expect(parts.copy_key).toMatchObject({ version: 3, page_key: w.pageKey });
    expect(parts.page_sealed).toMatch(/^[A-Za-z0-9_-]{107}$/);
    const seed = w.opened(parts.page_sealed);
    expect(toB64(w.s, w.s.crypto_box_seed_keypair(seed).publicKey)).toBe(parts.copy_key.public_key);
    expect(() => w.s.crypto_box_seal_open(fromB64(w.s, parts.page_sealed), w.other.publicKey, w.other.privateKey)).toThrow();
    // A copy the clinic seals to the public half, opened by the page with the seed.
    const copy = w.s.crypto_box_seal(w.s.from_string('Control, nothing to do'), fromB64(w.s, parts.copy_key.public_key));
    const pair = w.s.crypto_box_seed_keypair(seed);
    expect(w.s.to_string(w.s.crypto_box_seal_open(copy, pair.publicKey, pair.privateKey))).toBe('Control, nothing to do');
  });

  it('is made only for an app id and a version as Spine gives them, and only for the app the request names', async () => {
    const sofia = await account();
    const w = await appAndPage();
    for (const [id, v] of [['app/1', 1], [APP1, 0], [APP1, 1.5], [APP1, Number.NaN]] as const) await expect(copyKeyParts(sofia, id, w.pageKey, v)).rejects.toThrow();
    const r = requestOf(`?response_type=code&client_id=${APP2}&redirect_uri=${encodeURIComponent(BACK)}&scope=openid&code_challenge=${CHALLENGE}&code_challenge_method=S256&page_key=${w.pageKey}`)!;
    await expect(unlockRedirect(r, w.app, sofia, { version: async () => ({ version: 1 }), unlock: async () => ({ redirect: BACK }) })).rejects.toThrow();
  });

  it('is asked for alone, with no window, only by a page that sent its key and for no more than openid and email', () => {
    const q = (extra: string) => requestOf(`?response_type=code&client_id=${APP1}&redirect_uri=${encodeURIComponent(BACK)}&code_challenge=${CHALLENGE}&code_challenge_method=S256&${extra}`);
    const key = `page_key=${'A'.repeat(43)}`;
    expect(unlockable(q(`scope=openid&${key}`)!)).toBe(true);
    expect(unlockable(q(`scope=openid email&prompt=unlock&${key}`)!)).toBe(true);
    expect(unlockable(q('scope=openid&prompt=unlock')!)).toBe(false);
    expect(unlockable(q(`scope=openid visits&prompt=unlock&${key}`)!)).toBe(false);
    expect(unlockable(q(`scope=openid&prompt=login&${key}`)!)).toBe(false);
    expect(unlockable(q(`scope=openid&spine_doctor=abcdefghij&${key}`)!)).toBe(false);
    // A key that is not one is not a request this page answers; prompt=unlock never counts as a remembered sign-in.
    expect(q('scope=openid&page_key=short')).toBeNull();
    expect(rememberable(q(`scope=openid&prompt=unlock&${key}`)!)).toBe(false);
  });

  it('is sent alone with what is sealed to the app, at the version the server counts, and goes back where the server says', async () => {
    const sofia = await account();
    const w = await appAndPage();
    const r = requestOf(`?response_type=code&client_id=${APP1}&redirect_uri=${encodeURIComponent(BACK)}&scope=openid&state=s-1&nonce=n-1&code_challenge=${CHALLENGE}&code_challenge_method=S256&prompt=unlock&page_key=${w.pageKey}`)!;
    const sent: Parameters<UnlockDeps['unlock']>[0][] = [];
    const to = await unlockRedirect(r, w.app, sofia, { version: async () => ({ version: 2 }), unlock: async body => { sent.push(body); return { redirect: `${BACK}?code=c-1&state=s-1` }; } });
    expect(to).toBe(`${BACK}?code=c-1&state=s-1`);
    expect(sent[0]).toMatchObject({ client_id: APP1, redirect_uri: BACK, scope: ['openid'], state: 's-1', nonce: 'n-1', code_challenge: CHALLENGE, copy_key_version: 2 });
    const told = w.signedIn(sent[0].sealed);
    expect(told.copy_key).toEqual({ public_key: (await copyKeyFor(sofia, APP1, 2)).publicKey, version: 2, page_key: w.pageKey });
    expect(toB64(w.s, w.s.crypto_box_seed_keypair(w.opened(sent[0].page_sealed)).publicKey)).toBe(told.copy_key!.public_key);
  });
});
