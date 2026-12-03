import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { openDatabase } from 'spine-core/store/sqlite/connection.js';
import { openNative } from 'spine-core/testing/driver-native.js';
import { usageRepository } from 'spine-core/store/sqlite/usage.js';
import { createTaskClients } from 'spine-core/llm/index.js';
import { useRelayHooks } from 'spine-core/llm/adapters/relay.js';
import { buildTranslationPrompt } from 'spine-core/llm/prompts.js';
import { checkReceipt, receiptKeys, requestOf } from 'spine-core/relay/receipt.js';
import type { TaskClients } from 'spine-core/llm/tasks.js';
import { createRelay } from '../relay/relay.js';
import { newReceiptKey, receiptSigner } from '../relay/receipt-key.js';
import { issueToken } from '../relay/token.js';
import { standInClients } from '../testing/stand-in.js';
import { testSecret } from './helpers/secrets.js';

/**
 * The relay signs a receipt for each translation it answers (SECURITY.md M-56, T-71), and the device's adapter hands it up with the result:
 * through the real relay and the real adapter, the receipt checks out against the request the device rebuilds from its own text, and only then.
 */
const SECRET = testSecret('relay-receipt');
const MODEL = 'gemini-test-flash';
const answer = { title: 'Complete blood count', summary: null, notes: null, fields: [], measurements: [{ id: 'm1', name: 'Haemoglobin' }], doctors: [] };

let server: Server;
let device: TaskClients;
let publicKey = '';
let subject = 'share:link-1';
let signing = true;

beforeAll(async () => {
  const key = newReceiptKey();
  publicKey = key.publicKey;
  const signer = await receiptSigner(key.seed);
  expect(signer.publicKey).toBe(key.publicKey);
  const stand = standInClients({ translation: answer, titles: answer, continuation: { is_continuation: false, confidence: 1, reasoning: '' } });
  const handle = createRelay({
    secret: SECRET, allowedOrigin: 'https://app.example', dailyCalls: 100, dailySharedCalls: 100, dailyDemoCalls: 0, dailyDemoTotalCalls: 0, maxBodyBytes: 100_000,
    usage: usageRepository(openDatabase(':memory:', openNative, undefined, 'accounts')),
    clients: model => (model === undefined || model === MODEL ? stand.clients : null),
    embedder: () => ({ enabled: false, id: 'none', dims: 0, embed: async () => [] }),
    get receipts() { return signing ? signer : undefined; },
  });
  server = createServer((req, res) => void handle(req, res));
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  useRelayHooks({ tokenProvider: async () => issueToken(SECRET, subject, 60_000).token, fetchImpl: (url, init) => fetch(String(url).replace(/^https:\/\/[^/]+/, `http://127.0.0.1:${port}`), init) });
  device = createTaskClients({ provider: 'relay', model: MODEL, endpoint: 'relay.example', maxTokens: { continuation: 1000, extraction: 1000, page: 1000 }, maxRetries: 0, contextChars: 100_000 });
});
afterAll(() => { useRelayHooks({}); return new Promise<void>(r => server.close(() => r())); });

const SALT = 'dGVzdC1zYWx0LWZvci1yZWNlaXB0cw';
const piece = { title: 'Hemoleucogramă', summary: null, notes: null, fields: [], measurements: [{ id: 'm1', name: 'Hemoglobină' }], doctors: [] };
const prompt = buildTranslationPrompt(piece, 'English', 'Romanian');

async function translate(task: 'translation' | 'titles' = 'translation', salt: string | null = SALT) {
  let got: { receipt: unknown; result: unknown } | null = null;
  const result = await device[task].invoke(prompt, { configurable: salt ? { receipt: { salt, take: (receipt: unknown, raw: unknown) => { got = { receipt, result: raw }; } } } : {} } as never);
  return { result, got: got as { receipt: unknown; result: unknown } | null };
}

describe('the relay’s receipt for a translation', () => {
  it('comes with the answer and checks out against the request the device rebuilds from its own text', async () => {
    const { result, got } = await translate();
    expect(result).toEqual(answer);
    expect(got?.result).toEqual(answer);
    const keys = await receiptKeys(publicKey);
    const request = requestOf('translation', MODEL, [{ type: 'human', content: buildTranslationPrompt(piece, 'English', 'Romanian') }]);
    expect(await checkReceipt(got!.receipt, keys, { salt: SALT, request, result: got!.result, subject: 'share:link-1' })).toMatchObject({ ok: true, receipt: { task: 'translation', model: MODEL, subject: 'share:link-1' } });
    // The same answer for a text since changed, or claimed for another link, does not.
    const changed = requestOf('translation', MODEL, [{ type: 'human', content: buildTranslationPrompt({ ...piece, title: 'Hemoleucogramă completă' }, 'English', 'Romanian') }]);
    expect(await checkReceipt(got!.receipt, keys, { salt: SALT, request: changed, result: got!.result })).toEqual({ ok: false, why: 'request' });
    expect(await checkReceipt(got!.receipt, keys, { salt: SALT, request, result: got!.result, subject: 'share:link-2' })).toEqual({ ok: false, why: 'subject' });
  });

  it('names whose pass the call was made with: an account’s too, and a list’s translation is one', async () => {
    subject = 'user-7';
    const { got } = await translate('titles');
    subject = 'share:link-1';
    expect(got?.receipt).toMatchObject({ task: 'titles', subject: 'user-7' });
  });

  it('is not given without a salt, for another task, or by a relay with no key', async () => {
    expect((await translate('translation', null)).got).toBeNull();
    let taken = false;
    subject = 'user-7'; // a share's pass does not read pages
    await device.continuation.invoke('Page 1 and page 2', { configurable: { receipt: { salt: SALT, take: () => { taken = true; } } } } as never);
    expect(taken).toBe(false);
    subject = 'share:link-1';
    signing = false;
    expect((await translate()).got).toBeNull();
    signing = true;
  });
});
