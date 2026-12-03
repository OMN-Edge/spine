import { describe, it, expect } from 'vitest';
import { createAccountKeys } from './keys';
import { sodium, toB64 } from './sodium';
import {
  giveSupportKey, keyCode, makeSupportKey, newRequest, openContext, openMessage, openSupportKey, receiveSupportKey, requestKeyForPerson, requestKeyForSupport, sealMessage,
} from './support';

/**
 * SECURITY.md M-58: what a person writes to support opens on their own devices and on the desk, and nowhere else; a message cannot be moved to another
 * request or passed off as the other side's; the support key is given only to the account it was boxed for, by the one who gave it.
 */
const FAST = { alg: 'argon2id13' as const, ops: 2, memKiB: 19456 };
const account = async () => (await createAccountKeys('a long enough master password', FAST)).unlocked;

describe('a conversation with support', () => {
  it('opens for the person and for the desk, and for no other account or key', async () => {
    const [maria, ana, stranger] = await Promise.all([account(), account(), account()]);
    const made = await makeSupportKey(ana);
    const r = await newRequest(maria, { id: made.pair.id, public_key: made.publicKey }, 'Nu găsesc unde adaug o poză.', { page: 'Add a document' });
    // Maria's other devices hold the same account key.
    const forMaria = await requestKeyForPerson(maria, r.id, r.wrapped_user);
    const pair = await openSupportKey(ana, made.pair.id, made.publicKey, made.sealed);
    const forDesk = await requestKeyForSupport(pair!, r.wrapped_support);
    expect(await openMessage(forMaria!, r.id, 'person', 'text', r.body)).toEqual({ text: 'Nu găsesc unde adaug o poză.' });
    expect(await openMessage(forDesk!, r.id, 'person', 'text', r.body)).toEqual({ text: 'Nu găsesc unde adaug o poză.' });
    expect(await openContext(forDesk!, r.id, r.context)).toEqual({ page: 'Add a document' });
    // Another account opens nothing: not the request's key, not the support key.
    expect(await requestKeyForPerson(stranger, r.id, r.wrapped_user)).toBeNull();
    expect(await openSupportKey(stranger, made.pair.id, made.publicKey, made.sealed)).toBeNull();
    const other = await makeSupportKey(stranger);
    expect(await requestKeyForSupport(other.pair, r.wrapped_support)).toBeNull();
  });

  it('refuses a message moved to another request, or passed off as the other side’s, or of another kind', async () => {
    const maria = await account();
    const made = await makeSupportKey(maria);
    const r = await newRequest(maria, { id: made.pair.id, public_key: made.publicKey }, 'first', {});
    const key = (await requestKeyForPerson(maria, r.id, r.wrapped_user))!;
    const reply = await sealMessage(key, r.id, 'support', 'text', { text: 'Bună, Maria.' });
    expect(await openMessage(key, r.id, 'support', 'text', reply)).toEqual({ text: 'Bună, Maria.' });
    expect(await openMessage(key, r.id, 'person', 'text', reply)).toBeNull();
    expect(await openMessage(key, r.id, 'support', 'records_ask', reply)).toBeNull();
    expect(await openMessage(key, 'another-request', 'support', 'text', reply)).toBeNull();
  });

  it('is given to another person who answers only in a box from the giver, and refuses a key the server swapped', async () => {
    const [ana, dan, server] = await Promise.all([account(), account(), account()]);
    const made = await makeSupportKey(ana);
    const s = await sodium();
    const boxed = await giveSupportKey(ana, made.pair, toB64(s, dan.publicKey));
    const got = await receiveSupportKey(dan, made.pair.id, made.publicKey, boxed, toB64(s, ana.publicKey));
    expect(got && toB64(s, got.privateKey)).toBe(toB64(s, made.pair.privateKey));
    // A box the server made from a key of its own is not from the giver.
    const forged = await giveSupportKey(server, made.pair, toB64(s, dan.publicKey));
    expect(await receiveSupportKey(dan, made.pair.id, made.publicKey, forged, toB64(s, ana.publicKey))).toBeNull();
    // A public half that is not the private half's is refused, so requests are never sealed to a key the server swapped in.
    const swapped = await makeSupportKey(server);
    expect(await openSupportKey(ana, made.pair.id, swapped.publicKey, made.sealed)).toBeNull();
    // The codes the two screens compare differ when the key differs.
    expect(await keyCode(toB64(s, dan.publicKey), 'person')).not.toBe(await keyCode(toB64(s, server.publicKey), 'person'));
    expect(await keyCode(made.publicKey, 'support')).toMatch(/^[A-Z2-9]{4} [A-Z2-9]{4}$/);
  });
});
