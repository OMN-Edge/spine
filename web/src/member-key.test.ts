import { describe, it, expect } from 'vitest';
import { createAccountKeys } from './crypto/keys';
import { sodium, toB64, fromB64 } from './crypto/sodium';
import { memberKeyFor, sealMemberKeys } from './crypto/apps';
import { requestOf, withMemberKeys } from './app-requests';

/**
 * A clinic member's key kept in their Spine account (docs/clinic-backbone.md, step 11; SECURITY.md M-62): made on each device from the account's key and a label
 * the app's page chose, the same on every device and another for each label and app, and sealed to the clinic sign-in's page key, which alone opens it. Invented keys.
 */
const FAST = { alg: 'argon2id13' as const, ops: 2, memKiB: 19456 };
const APP = 'CabinetCheieApp0000001';
const OTHER = 'CabinetAltulApp0000002';
const CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';

describe('a member’s key kept in the account', () => {
  it('is the same on every device of the account, and another for another label, app or account', async () => {
    const keys = await createAccountKeys('a long enough master password', FAST);
    // A second device: the account's key opened there again is the same key.
    const again = { ...keys.unlocked, privateKey: new Uint8Array(keys.unlocked.privateKey) };
    const slot = 'label-of-a-clinic-00001';
    const one = await memberKeyFor(keys.unlocked, APP, slot);
    expect((await memberKeyFor(again, APP, slot)).publicKey).toBe(one.publicKey);
    expect((await memberKeyFor(keys.unlocked, APP, 'label-of-a-clinic-00002')).publicKey).not.toBe(one.publicKey);
    expect((await memberKeyFor(keys.unlocked, OTHER, slot)).publicKey).not.toBe(one.publicKey);
    const someoneElse = await createAccountKeys('another long master password', FAST);
    expect((await memberKeyFor(someoneElse.unlocked, APP, slot)).publicKey).not.toBe(one.publicKey);
    await expect(memberKeyFor(keys.unlocked, APP, 'short')).rejects.toThrow();
  });

  it('reaches the page sealed to its key, which alone opens it and makes the key pair from each seed', async () => {
    const s = await sodium();
    const keys = await createAccountKeys('a long enough master password', FAST);
    const page = s.crypto_box_keypair();
    const slots = ['label-of-a-clinic-00001', 'label-of-a-clinic-00002'];
    const sealed = await sealMemberKeys(keys.unlocked, APP, [...slots, slots[0]!], toB64(s, page.publicKey));
    const opened = JSON.parse(s.to_string(s.crypto_box_seal_open(fromB64(s, sealed), page.publicKey, page.privateKey))) as { v: number; keys: Array<{ slot: string; seed: string }> };
    expect(opened.v).toBe(1);
    expect(opened.keys.map(k => k.slot)).toEqual(slots);
    for (const k of opened.keys) expect(toB64(s, s.crypto_box_seed_keypair(fromB64(s, k.seed)).publicKey)).toBe((await memberKeyFor(keys.unlocked, APP, k.slot)).publicKey);
    const stranger = s.crypto_box_keypair();
    expect(() => s.crypto_box_seal_open(fromB64(s, sealed), stranger.publicKey, stranger.privateKey)).toThrow();
  });

  it('is asked for in a clinic sign-in alone, with its page key and no signature', () => {
    const base = `response_type=code&client_id=${APP}&redirect_uri=https%3A%2F%2Fclinic.example%2Fback&code_challenge=${CHALLENGE}&code_challenge_method=S256`;
    const pageKey = 'A'.repeat(43);
    expect(requestOf(`?${base}&scope=openid+clinic&page_key=${pageKey}&member_key=label-of-a-clinic-00001`)).toMatchObject({ member_page_key: pageKey, member_key: 'label-of-a-clinic-00001' });
    expect(requestOf(`?${base}&scope=openid+clinic&page_key=${pageKey}`)).toMatchObject({ member_page_key: pageKey });
    expect(requestOf(`?${base}&scope=openid+clinic&page_key=${pageKey}`)).not.toHaveProperty('page_key');
    // A label without a page key, one not in the form, a signed key in a clinic sign-in, or a label in a patient's sign-in: not a request this page answers.
    expect(requestOf(`?${base}&scope=openid+clinic&member_key=label-of-a-clinic-00001`)).toBeNull();
    expect(requestOf(`?${base}&scope=openid+clinic&page_key=${pageKey}&member_key=x`)).toBeNull();
    expect(requestOf(`?${base}&scope=openid+clinic&page_key=${pageKey}&page_key_sig=${'B'.repeat(86)}`)).toBeNull();
    expect(requestOf(`?${base}&scope=openid&page_key=${pageKey}&page_key_sig=${'B'.repeat(86)}&member_key=label-of-a-clinic-00001`)).toBeNull();
  });

  it('goes to the page in the fragment of a clinic sign-in’s answer, beside its code, never in a request', () => {
    const back = withMemberKeys('https://clinic.example/back#code=c0de&state=st&iss=https%3A%2F%2Fspine.example', 'sealed-keys');
    const u = new URL(back);
    expect(u.search).toBe('');
    expect(Object.fromEntries(new URLSearchParams(u.hash.slice(1)))).toEqual({ code: 'c0de', state: 'st', iss: 'https://spine.example', member_sealed: 'sealed-keys' });
    // An answer with no code (an error) is left as it is.
    expect(withMemberKeys('https://clinic.example/back#error=access_denied', 'sealed-keys')).toBe('https://clinic.example/back#error=access_denied');
  });
});
