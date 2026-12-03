import { describe, expect, it } from 'vitest';
import { canonical, checkReceipt, keyId, receiptKeys, receiptMessage, requestOf, saltedDigest, type Receipt } from '../relay/receipt.js';

/**
 * The relay's receipt for a translation (SECURITY.md M-56, T-71): one JSON whatever the order of keys, and a receipt good only for the words it
 * was made for, the model that was named, the link whose pass it was, and the result as given. Invented texts.
 */
const b64url = (bytes: ArrayBuffer) => Buffer.from(bytes).toString('base64url');

async function signer() {
  const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])) as { publicKey: import("node:crypto").webcrypto.CryptoKey; privateKey: import("node:crypto").webcrypto.CryptoKey };
  const publicKey = b64url(await crypto.subtle.exportKey('raw', pair.publicKey));
  const id = await keyId(publicKey);
  const sign = async (message: string) => b64url(await crypto.subtle.sign({ name: 'Ed25519' }, pair.privateKey, new TextEncoder().encode(message)));
  return { publicKey, id, sign };
}

const SALT = 'c2FsdC1mb3ItYS10ZXN0LXg';
const prompt = 'Translate the text values of this medical record into English. {"title":"Hemoleucogramă \\"completă\\"\\n"}';
const request = requestOf('translation', 'model-a', [{ type: 'human', content: prompt }]);
const result = { title: 'Complete blood count', fields: [{ id: 'f1', value: 'Ușor crescut', label: null }] };

async function receiptFor(s: Awaited<ReturnType<typeof signer>>, over: Partial<Receipt> = {}): Promise<Receipt> {
  const signed = { v: 1 as const, key: s.id, task: 'translation' as const, model: 'model-a', answered: 'model-a', subject: 'share:link-1', at: 1_700_000_000_000, request: await saltedDigest(SALT, request), result: await saltedDigest(SALT, result), ...over };
  return { ...signed, sig: await s.sign(receiptMessage(signed)) };
}

describe('one JSON for a value', () => {
  it('sorts keys at every depth, keeps diacritics, escapes and the order of lists, and drops what JSON drops', () => {
    expect(canonical({ b: 1, a: { d: 'ă', c: ['x', 'y'] }, e: undefined })).toBe('{"a":{"c":["x","y"],"d":"ă"},"b":1}');
    expect(canonical({ t: 'line\n"quoted" \\ ț' })).toBe(canonical(JSON.parse(JSON.stringify({ t: 'line\n"quoted" \\ ț' }))));
    expect(canonical({ x: 1, y: 2 })).toBe(canonical({ y: 2, x: 1 }));
  });

  it('gives a different digest under another salt, so a short text cannot be looked up', async () => {
    expect(await saltedDigest(SALT, 'Penicilină')).not.toBe(await saltedDigest('YW5vdGhlci1zYWx0LWZvci1h', 'Penicilină'));
  });
});

describe('a receipt', () => {
  it('is good for the words, the model, the link and the result it was made for', async () => {
    const s = await signer();
    const keys = await receiptKeys(` ${s.publicKey} , not-a-key`);
    expect([...keys.keys()]).toEqual([s.id]);
    expect(await checkReceipt(await receiptFor(s), keys, { salt: SALT, request, result, subject: 'share:link-1' })).toMatchObject({ ok: true });
  });

  it('is refused for other words, another model, another link, another result, another key or a changed signature', async () => {
    const s = await signer();
    const keys = await receiptKeys(s.publicKey);
    const good = await receiptFor(s);
    const check = (raw: unknown, over: Partial<Parameters<typeof checkReceipt>[2]> = {}) => checkReceipt(raw, keys, { salt: SALT, request, result, subject: 'share:link-1', ...over });
    expect(await check(good, { request: requestOf('translation', 'model-a', [{ type: 'human', content: prompt.replace('completă', 'complet') }]) })).toEqual({ ok: false, why: 'request' });
    expect(await check(good, { request: requestOf('translation', 'model-b', [{ type: 'human', content: prompt }]) })).toEqual({ ok: false, why: 'request' });
    expect(await check(good, { subject: 'share:link-2' })).toEqual({ ok: false, why: 'subject' });
    expect(await check(good, { result: { ...result, title: 'Hemoglobin' } })).toEqual({ ok: false, why: 'result' });
    expect(await check(good, { salt: 'YW5vdGhlci1zYWx0LWZvci1h' })).toEqual({ ok: false, why: 'request' });
    expect(await checkReceipt(good, await receiptKeys((await signer()).publicKey), { salt: SALT, request, result })).toEqual({ ok: false, why: 'key' });
    // Signed by another key under this key's id, or with a field changed after signing.
    const other = await signer();
    expect(await check(await receiptFor({ ...other, id: s.id }))).toEqual({ ok: false, why: 'signature' });
    expect(await check({ ...good, answered: 'model-z' })).toEqual({ ok: false, why: 'signature' });
    expect(await check({ ...good, task: 'chat' })).toEqual({ ok: false, why: 'shape' });
    expect(await check({ ...good, extra: 1 })).toEqual({ ok: false, why: 'shape' });
  });
});
