import { describe, it, expect } from 'vitest';
import { createAccountKeys } from './crypto/keys';
import { sodium, toB64, fromB64 } from './crypto/sodium';
import { copyKeyFor, sealForApp } from './crypto/apps';
import { requestOf } from './app-requests';
import { rememberable } from './remembered';
import { copyKeyParts, NotPinned, unlockable, unlockRedirect, type UnlockDeps } from './copy-key';
import { appKeyState, pageKeyMessage, pageKeySigned, pinnedSignKey, rememberAppKey, sealAppPin } from './crypto/app-pin';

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
  const sign = s.crypto_sign_keypair();
  const pageKey = toB64(s, page.publicKey);
  return {
    s, app: { id: APP1, box_key: toB64(s, box.publicKey), sign_key: toB64(s, sign.publicKey) }, pageKey,
    /** The app's server, signing its page's key for a sign-in, as the guide says. */
    sign: (r: { client_id: string; redirect_uri: string; code_challenge: string }, key = sign.privateKey, bound?: { public_key: string; version: number }) => toB64(s, s.crypto_sign_detached(s.from_string(pageKeyMessage({ ...r, page_key: pageKey }, bound)), key)),
    otherSign: s.crypto_sign_keypair(),
    /** The app's server, opening what the device sealed to it, as the guide says. */
    signedIn: (sealed: string) => {
      const outer = JSON.parse(s.to_string(fromB64(s, sealed))) as { from: string; box: string };
      const all = fromB64(s, outer.box);
      return JSON.parse(s.to_string(s.crypto_box_open_easy(all.slice(s.crypto_box_NONCEBYTES), all.slice(0, s.crypto_box_NONCEBYTES), fromB64(s, outer.from), box.privateKey))) as { copy_key?: { public_key: string; version: number; proof: string; page_key: string } };
    },
    /** The app's page, opening the seed sealed to it. */
    opened: (pageSealed: string) => s.crypto_box_seal_open(fromB64(s, pageSealed), page.publicKey, page.privateKey),
    other: s.crypto_box_keypair(),
    /** The app's server, checking that whoever told it a key for the copies holds it, as the guide says. */
    proves: (c: { public_key: string; version: number; proof: string }, appId = APP1, nonce = '') => {
      try {
        const all = fromB64(s, c.proof);
        return s.to_string(s.crypto_box_open_easy(all.slice(s.crypto_box_NONCEBYTES), all.slice(0, s.crypto_box_NONCEBYTES), fromB64(s, c.public_key), box.privateKey)) === `spine-copy-key:v1\n${appId}\n${c.version}\n${nonce}`;
      } catch { return false; }
    },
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
    const parts = await copyKeyParts(sofia, w.app, w.pageKey, 3, null);
    expect(parts.copy_key).toMatchObject({ version: 3, page_key: w.pageKey });
    // Only the holder of the key proves it: the same claim with another public half, another version or for another app does not open as one.
    expect(w.proves(parts.copy_key)).toBe(true);
    expect(w.proves({ ...parts.copy_key, public_key: toB64(w.s, w.other.publicKey) })).toBe(false);
    expect(w.proves({ ...parts.copy_key, version: 4 })).toBe(false);
    expect(w.proves(parts.copy_key, APP2)).toBe(false);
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
    for (const [id, v] of [['app/1', 1], [APP1, 0], [APP1, 1.5], [APP1, Number.NaN]] as const) await expect(copyKeyParts(sofia, { id, box_key: w.app.box_key }, w.pageKey, v, null)).rejects.toThrow();
    const r = requestOf(`?response_type=code&client_id=${APP2}&redirect_uri=${encodeURIComponent(BACK)}&scope=openid&code_challenge=${CHALLENGE}&code_challenge_method=S256&page_key=${w.pageKey}&page_key_sig=${w.sign({ client_id: APP2, redirect_uri: BACK, code_challenge: CHALLENGE })}`)!;
    await expect(unlockRedirect(r, w.app, sofia, { copyKey: async () => ({ version: 1, pin: null }), unlock: async () => ({ redirect: BACK }) })).rejects.toThrow();
  });

  it('is asked for alone, with no window, only by a page that sent its key and for no more than openid and email', () => {
    const q = (extra: string) => requestOf(`?response_type=code&client_id=${APP1}&redirect_uri=${encodeURIComponent(BACK)}&code_challenge=${CHALLENGE}&code_challenge_method=S256&${extra}`);
    const key = `page_key=${'A'.repeat(43)}&page_key_sig=${'B'.repeat(86)}`;
    expect(unlockable(q(`scope=openid&${key}`)!)).toBe(true);
    expect(unlockable(q(`scope=openid email&prompt=unlock&${key}`)!)).toBe(true);
    expect(unlockable(q('scope=openid&prompt=unlock')!)).toBe(false);
    expect(unlockable(q(`scope=openid visits&prompt=unlock&${key}`)!)).toBe(false);
    expect(unlockable(q(`scope=openid&prompt=login&${key}`)!)).toBe(false);
    expect(unlockable(q(`scope=openid&spine_doctor=abcdefghij&${key}`)!)).toBe(false);
    // A key that is not one is not a request this page answers; prompt=unlock never counts as a remembered sign-in.
    expect(q('scope=openid&page_key=short')).toBeNull();
    // A page key comes with the app's signature, and a signature with a page key.
    expect(q(`scope=openid&page_key=${'A'.repeat(43)}`)).toBeNull();
    expect(q(`scope=openid&page_key_sig=${'B'.repeat(86)}`)).toBeNull();
    expect(rememberable(q(`scope=openid&prompt=unlock&${key}`)!)).toBe(false);
  });

  it('is sent alone with what is sealed to the app, at the version the server counts, and goes back where the server says', async () => {
    const sofia = await account();
    const w = await appAndPage();
    const r = requestOf(`?response_type=code&client_id=${APP1}&redirect_uri=${encodeURIComponent(BACK)}&scope=openid&state=s-1&nonce=n-1&code_challenge=${CHALLENGE}&code_challenge_method=S256&prompt=unlock&page_key=${w.pageKey}&page_key_sig=${w.sign({ client_id: APP1, redirect_uri: BACK, code_challenge: CHALLENGE }, undefined, { public_key: (await copyKeyFor(sofia, APP1, 2)).publicKey, version: 2 })}`)!;
    const sent: Parameters<UnlockDeps['unlock']>[0][] = [];
    const pin = await sealAppPin(sofia, { ...w.app, id: APP1, sign_key: w.app.sign_key });
    const to = await unlockRedirect(r, w.app, sofia, { copyKey: async () => ({ version: 2, pin }), unlock: async body => { sent.push(body); return { redirect: `${BACK}?code=c-1&state=s-1` }; } });
    expect(to).toBe(`${BACK}?code=c-1&state=s-1`);
    expect(sent[0]).toMatchObject({ client_id: APP1, redirect_uri: BACK, scope: ['openid'], state: 's-1', nonce: 'n-1', code_challenge: CHALLENGE, copy_key_version: 2 });
    const told = w.signedIn(sent[0].sealed);
    expect(told.copy_key).toMatchObject({ public_key: (await copyKeyFor(sofia, APP1, 2)).publicKey, version: 2, page_key: w.pageKey });
    expect(w.proves(told.copy_key!, APP1, 'n-1')).toBe(true);
    // Good for this sign-in only: replayed for another nonce it does not open as one.
    expect(w.proves(told.copy_key!, APP1, 'n-2')).toBe(false);
    expect(w.proves(told.copy_key!)).toBe(false);
    expect(toB64(w.s, w.s.crypto_box_seed_keypair(w.opened(sent[0].page_sealed)).publicKey)).toBe(told.copy_key!.public_key);
  });

  it('is given without the window only for a page key the app’s pinned key signed for this sign-in', async () => {
    const sofia = await account();
    const w = await appAndPage();
    const ask = (sig: string, challenge = CHALLENGE) => requestOf(`?response_type=code&client_id=${APP1}&redirect_uri=${encodeURIComponent(BACK)}&scope=openid&code_challenge=${challenge}&code_challenge_method=S256&prompt=unlock&page_key=${w.pageKey}&page_key_sig=${sig}`)!;
    const mine = { public_key: (await copyKeyFor(sofia, APP1, 1)).publicKey, version: 1 };
    const signed = w.sign({ client_id: APP1, redirect_uri: BACK, code_challenge: CHALLENGE }, undefined, mine);
    const pinOf = (key: string, who = sofia) => sealAppPin(who, { ...w.app, id: APP1, sign_key: key });
    const go = (r: ReturnType<typeof ask>, pin: string | null, app = w.app) => unlockRedirect(r, app, sofia, { copyKey: async () => ({ version: 1, pin }), unlock: async () => ({ redirect: `${BACK}?code=c` }) });
    expect(await go(ask(signed), await pinOf(w.app.sign_key))).toBe(`${BACK}?code=c`);
    // No pin (an approval from before, or one the server dropped), a pin of another key, a pin another account made: the window decides.
    await expect(go(ask(signed), null)).rejects.toBeInstanceOf(NotPinned);
    const other = toB64(w.s, w.otherSign.publicKey);
    await expect(go(ask(signed), await pinOf(other))).rejects.toBeInstanceOf(NotPinned);
    await expect(go(ask(signed), await pinOf(w.app.sign_key, await account()))).rejects.toBeInstanceOf(NotPinned);
    // The server shows another box key for the app than the one pinned (to read what the device seals to it): refused, with the right signing key and signature.
    await expect(go(ask(signed), await pinOf(w.app.sign_key), { ...w.app, box_key: toB64(w.s, w.other.publicKey) })).rejects.toBeInstanceOf(NotPinned);
    // The server shows another key for the app than the one pinned, and that key signed: refused.
    await expect(go(ask(w.sign({ client_id: APP1, redirect_uri: BACK, code_challenge: CHALLENGE }, w.otherSign.privateKey)), await pinOf(w.app.sign_key), { ...w.app, sign_key: other })).rejects.toBeInstanceOf(NotPinned);
    // A page key signed by another key, or for another sign-in.
    await expect(go(ask(w.sign({ client_id: APP1, redirect_uri: BACK, code_challenge: CHALLENGE }, w.otherSign.privateKey)), await pinOf(w.app.sign_key))).rejects.toBeInstanceOf(NotPinned);
    const otherChallenge = 'x'.repeat(43);
    await expect(go(ask(signed, otherChallenge), await pinOf(w.app.sign_key))).rejects.toBeInstanceOf(NotPinned);
    // What the app's server would sign for someone who opened its page as anyone else: unbound, or bound to their own key, or to another version of this one.
    await expect(go(ask(w.sign({ client_id: APP1, redirect_uri: BACK, code_challenge: CHALLENGE })), await pinOf(w.app.sign_key))).rejects.toBeInstanceOf(NotPinned);
    const theirs = { public_key: (await copyKeyFor(await account(), APP1, 1)).publicKey, version: 1 };
    await expect(go(ask(w.sign({ client_id: APP1, redirect_uri: BACK, code_challenge: CHALLENGE }, undefined, theirs)), await pinOf(w.app.sign_key))).rejects.toBeInstanceOf(NotPinned);
    await expect(go(ask(w.sign({ client_id: APP1, redirect_uri: BACK, code_challenge: CHALLENGE }, undefined, { ...mine, version: 2 })), await pinOf(w.app.sign_key))).rejects.toBeInstanceOf(NotPinned);
  });

  it('says the app’s key changed when the key shown is not the one pinned, or the pin is not this account’s', async () => {
    const sofia = await account();
    const w = await appAndPage();
    const other = toB64(w.s, w.otherSign.publicKey);
    expect(await appKeyState(sofia, w.app, null)).toEqual({ pinned: null, known: false, changed: false });
    expect(await appKeyState(sofia, w.app, await sealAppPin(sofia, { ...w.app, id: APP1, sign_key: w.app.sign_key }))).toEqual({ pinned: w.app.sign_key, known: true, changed: false });
    expect((await appKeyState(sofia, w.app, await sealAppPin(sofia, { ...w.app, id: APP1, sign_key: other }))).changed).toBe(true);
    expect((await appKeyState(sofia, w.app, await sealAppPin(await account(), { ...w.app, id: APP1, sign_key: w.app.sign_key }))).changed).toBe(true);
    // The box key, which the device seals the person's name, health summary and key for the copies to, is pinned with it: another one shown is a changed key.
    const otherBox = toB64(w.s, w.other.publicKey);
    expect((await appKeyState(sofia, { ...w.app, box_key: otherBox }, await sealAppPin(sofia, w.app))).changed).toBe(true);
    // A pin made for another app does not stand for this one.
    expect((await appKeyState(sofia, w.app, await sealAppPin(sofia, { ...w.app, id: APP2, sign_key: w.app.sign_key }))).changed).toBe(true);
    expect(await pageKeySigned({ client_id: APP1, redirect_uri: BACK, code_challenge: CHALLENGE, page_key: w.pageKey, page_key_sig: w.sign({ client_id: APP1, redirect_uri: BACK, code_challenge: CHALLENGE }) }, w.app.sign_key)).toBe(true);
    expect(await pageKeySigned({ client_id: APP1, redirect_uri: `${BACK}/x`, code_challenge: CHALLENGE, page_key: w.pageKey, page_key_sig: w.sign({ client_id: APP1, redirect_uri: BACK, code_challenge: CHALLENGE }) }, w.app.sign_key)).toBe(false);
  });

  it('remembers the key approved in this browser: a pin put back to an older key, or one that went missing, is a changed key', async () => {
    const kept = new Map<string, string>();
    const was = (globalThis as { localStorage?: unknown }).localStorage;
    (globalThis as { localStorage?: unknown }).localStorage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); }, removeItem: (k: string) => { kept.delete(k); } };
    try {
      const sofia = await account();
      const w = await appAndPage();
      const older = toB64(w.s, w.otherSign.publicKey);
      rememberAppKey(sofia, w.app);
      expect(await appKeyState(sofia, w.app, await sealAppPin(sofia, { ...w.app, id: APP1, sign_key: w.app.sign_key }))).toEqual({ pinned: w.app.sign_key, known: true, changed: false });
      // The server puts back the pin of the key the app had before, and shows that key: this browser remembers the newer one.
      expect((await appKeyState(sofia, { ...w.app, sign_key: older }, await sealAppPin(sofia, { ...w.app, id: APP1, sign_key: older }))).changed).toBe(true);
      // The server drops the pin and shows another key: known here, so changed, and no unbound page key is taken.
      expect(await appKeyState(sofia, { ...w.app, sign_key: older }, null)).toEqual({ pinned: null, known: true, changed: true });
    } finally {
      (globalThis as { localStorage?: unknown }).localStorage = was;
    }
  });

  it('lets an appointment link go only to the keys the person approved, both pinned and unchanged', async () => {
    const sofia = await account();
    const w = await appAndPage();
    const pin = await sealAppPin(sofia, w.app);
    expect(await pinnedSignKey(sofia, w.app, pin)).toBe(w.app.sign_key);
    expect(await pinnedSignKey(sofia, { ...w.app, box_key: toB64(w.s, w.other.publicKey) }, pin)).toBeNull();
    expect(await pinnedSignKey(sofia, { ...w.app, sign_key: toB64(w.s, w.otherSign.publicKey) }, pin)).toBeNull();
    expect(await pinnedSignKey(sofia, w.app, null)).toBeNull();
  });
});
