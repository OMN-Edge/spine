import { afterAll, beforeAll, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { v4 as uuidv4 } from 'uuid';
import { describeLive } from './support/live.js';
import { startWorld } from './support/world.js';
import { accountsSchema } from 'spine-core/store/sqlite/schema-accounts.js';
import { recordsSchema } from 'spine-core/store/sqlite/schema-records.js';
import { openDatabase } from 'spine-core/store/sqlite/connection.js';
import { openNative } from 'spine-core/testing/driver-native.js';
import { usageRepository } from 'spine-core/store/sqlite/usage.js';
import { createSqliteStoreWith } from 'spine-core/store/sqlite/store.js';
import { getStore, resetStore, type Store } from 'spine-core/store/index.js';
import { createChatLlm, createTaskClients, resetChatLlm } from 'spine-core/llm/index.js';
import type { TaskClients } from 'spine-core/llm/tasks.js';
import { loadLlmConfig } from 'spine-core/config.js';
import { useRelayHooks } from 'spine-core/llm/adapters/relay.js';
import { adoptKeptCalls, translateDocument, useKeptTranslations, type KeptCall } from 'spine-core/translation.js';
import { createRelay } from '../relay/relay.js';
import { newReceiptKey, receiptSigner } from '../relay/receipt-key.js';
import { issueToken } from '../relay/token.js';
import { OWNER_ID, seedPage, seedSourceFile } from '../__tests__/helpers/seed.js';

/**
 * A doctor reads a shared document in a language the link was not prepared in, and the next reader of the link reads it too (SECURITY.md M-56,
 * T-71). Through a relay that signs its receipts, in front of the real model. Asserted: the first reading translates it; the second makes no
 * translation call and shows the same words; the owner's records take the translation in, checked against their own text. Invented records.
 */
const SECRET = 'kept-translation-flow-secret-0123456789abcdef';
const LINK = 'link-kept-flow-aaaaaaaaaaaaaa';

describeLive('a reader’s translation, kept for the next reader and the owner', () => {
  let server: Server;
  let owner: Store;
  let documentId = '';
  let translations = 0;
  const saved = { ...process.env };
  const kept: KeptCall[] = [];

  beforeAll(async () => {
    await startWorld();
    owner = getStore();
    Object.assign(owner, { close: async () => undefined }); // a reader's store is put in use for a moment, which would close it
    const key = newReceiptKey();
    process.env.SPINE_RECEIPT_KEYS = key.publicKey;
    const config = loadLlmConfig();
    const real = createTaskClients(config);
    // The model the relay runs, counted: how many translation calls reach it.
    const counted: TaskClients = { ...real, translation: { invoke: (input: never, options: never) => { translations++; return real.translation.invoke(input, options); } } as never };
    const handle = createRelay({
      secret: SECRET, allowedOrigin: 'https://app.example', dailyCalls: 1000, dailySharedCalls: 1000, dailyDemoCalls: 0, dailyDemoTotalCalls: 0, maxBodyBytes: 4_000_000,
      usage: usageRepository(openDatabase(':memory:', openNative, undefined, 'accounts')),
      clients: model => (model === undefined || model === config.model ? counted : null),
      embedder: () => ({ enabled: false, id: 'none', dims: 0, embed: async () => [] }),
      receipts: await receiptSigner(key.seed),
    });
    server = createServer((req, res) => void handle(req, res));
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as AddressInfo).port;
    useRelayHooks({ tokenProvider: async () => issueToken(SECRET, `share:${LINK}`, 600_000).token, fetchImpl: (url, init) => fetch(String(url).replace(/^https:\/\/[^/]+/, `http://127.0.0.1:${port}`), init) });

    const sf = await seedSourceFile({ status: 'done' });
    const page = await seedPage(sf, { pageNumber: 1 });
    documentId = uuidv4();
    await owner.documents.create(OWNER_ID, { id: documentId, sourceFileId: sf, pageStart: 1, pageEnd: 1, title: 'Scrisoare medicală de externare', aiSummary: 'Pacienta a fost internată pentru pneumonie și externată ameliorată, cu tratament antibiotic pentru încă cinci zile.', docType: 'discharge_note', language: 'ro' });
    await owner.fields.create(OWNER_ID, { id: uuidv4(), documentId, pageId: page, label: 'recomandări', value: 'Control la medicul de familie peste două săptămâni', sourceSnippet: null, bbox: null, confidence: 1 });
  });
  afterAll(() => { useKeptTranslations(null); resetStore(owner); resetChatLlm(); useRelayHooks({}); process.env = saved; return new Promise<void>(r => server.close(() => r())); });

  /** The link's copy, opened as a reader's page opens it, with the page's own memory of what it keeps. */
  async function asReader() {
    const { changes } = await owner.slice({
      userId: OWNER_ID, documentIds: [documentId], includeText: false, includeScans: false,
      link: { id: LINK, label: null, createdAt: '2026-11-01T00:00:00.000Z', expiresAt: '2026-12-31T00:00:00.000Z', language: null, allowChat: false, overview: null },
      imagePathOf: () => '',
    });
    const reader = createSqliteStoreWith({ adapter: 'sqlite', location: ':memory:' }, () => openDatabase(':memory:', openNative, undefined, 'full'), `${accountsSchema}\n${recordsSchema}`);
    await reader.users.create({ id: OWNER_ID, email: 'shared@invalid.example', passwordHash: 'x', createdAt: '2026-11-01T00:00:00.000Z', verifiedAt: '2026-11-01T00:00:00.000Z', starterTags: false });
    await reader.changes.apply(changes);
    resetStore(reader);
    resetChatLlm(createChatLlm({ ...loadLlmConfig(), provider: 'relay', endpoint: 'relay.example' }));
    useKeptTranslations({ subject: `share:${LINK}`, fetch: async () => structuredClone(kept), keep: call => kept.push(structuredClone(call)) });
  }

  let first: Awaited<ReturnType<typeof translateDocument>>;

  it('translates the document for the first reader, and keeps each call with the relay’s receipt', async () => {
    await asReader();
    first = await translateDocument(OWNER_ID, documentId, 'de', { persistLanguage: false });
    expect(first).toMatchObject({ status: 'translated' });
    const doc = first as { title: string; ai_summary: string; fields: Record<string, { value: string }> };
    expect(doc.title).not.toBe('Scrisoare medicală de externare');
    expect(doc.ai_summary).toMatch(/Pneumonie|Lungenentzündung/i);
    expect(translations).toBeGreaterThan(0);
    expect(kept.length).toBe(translations);
  });

  it('gives the next reader the same words with no translation call', async () => {
    const before = translations;
    await asReader();
    const again = await translateDocument(OWNER_ID, documentId, 'de', { persistLanguage: false });
    expect(translations).toBe(before);
    expect(again).toMatchObject({ status: 'cached', title: (first as { title: string }).title, ai_summary: (first as { ai_summary: string }).ai_summary });
  });

  it('is taken into the owner’s records once checked against their own text', async () => {
    resetStore(owner);
    expect(await adoptKeptCalls(OWNER_ID, documentId, 'de', kept, `share:${LINK}`, owner)).toBe(kept.length);
    const before = translations;
    resetChatLlm(createChatLlm({ ...loadLlmConfig(), provider: 'relay', endpoint: 'relay.example' }));
    useKeptTranslations(null);
    expect(await translateDocument(OWNER_ID, documentId, 'de')).toMatchObject({ status: 'cached', title: (first as { title: string }).title });
    expect(translations).toBe(before);
  });
});
