import { ModelUnreachableError } from 'spine-core/llm/availability.js';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildTestApp, loginSession, testShareHost } from './helpers/app.js';
import { OWNER_ID, seedDocument } from './helpers/seed.js';
import { getStore } from 'spine-core/store/index.js';
import { resetChatLlm, type ChatLlm } from 'spine-core/llm/index.js';
import type { TranslationBundle } from 'spine-core/llm/types.js';

/**
 * A link made in a language: its documents are translated, then its copy is sealed again carrying them, so the first reader neither waits nor
 * translates them a second time on the owner's plan; it says it is being prepared until then, and the app picks it up again when it opens.
 */
let app: Awaited<ReturnType<typeof buildTestApp>>;
let cookie: string;
let release: () => void = () => undefined;
let held: Promise<void> = Promise.resolve();
const asked: TranslationBundle[] = [];
const llm = {
  translate: async (b: TranslationBundle) => {
    asked.push(b);
    await held;
    return { title: b.title && `EN ${b.title}`, summary: b.summary && `EN ${b.summary}`, notes: b.notes && `EN ${b.notes}`, source_language: 'ro', fields: b.fields.map(f => ({ ...f, value: `EN ${f.value}` })), measurements: b.measurements.map(m => ({ ...m, name: `EN ${m.name}` })), doctors: [] };
  },
} as unknown as ChatLlm;
beforeAll(async () => { app = await buildTestApp(); cookie = await loginSession(app); });
afterAll(async () => { await app.close(); });
afterEach(() => { resetChatLlm(); vi.restoreAllMocks(); asked.length = 0; });

const settle = async (until: () => Promise<boolean>) => { for (let i = 0; i < 200 && !(await until()); i++) await new Promise(r => setTimeout(r, 5)); };
const listed = async () => (await app.inject({ method: 'GET', url: '/api/share-links', headers: { cookie } })).json() as Array<{ id: string; preparing?: boolean }>;

describe('a link made in a language', () => {
  it('says it is being prepared while its documents are translated, then seals its copy again with them', async () => {
    resetChatLlm(llm);
    held = new Promise(r => { release = r; });
    const publish = vi.spyOn(testShareHost, 'publish');
    const doc = await seedDocument();
    await getStore().documents.update(OWNER_ID, doc.id, { title: 'Buletin', language: 'ro' });
    const created = await app.inject({ method: 'POST', url: '/api/share-links', headers: { cookie }, payload: { scope: 'document_ids', scope_value: [doc.id], expires_days: 7, language: 'en' } });
    expect(created.statusCode).toBe(201);
    const { id } = created.json() as { id: string };
    expect(publish).toHaveBeenCalledTimes(1);
    expect((await listed()).find(l => l.id === id)?.preparing).toMatchObject({ done: 0, total: 1 });

    release();
    await settle(async () => !(await listed()).find(l => l.id === id)?.preparing);
    expect((await listed()).find(l => l.id === id)?.preparing).toBeUndefined();
    expect(await getStore().translations.get(OWNER_ID, doc.id, 'en')).not.toBeNull();
    expect(publish).toHaveBeenCalledTimes(2);
    expect(publish.mock.calls[1][0]).toMatchObject({ newKey: false, unlessUnchanged: true });
  });

  it('counts a document already translated from the start, so preparing again never shows the count falling back', async () => {
    held = Promise.resolve();
    resetChatLlm(llm);
    const [done, todo] = [await seedDocument(), await seedDocument()];
    await getStore().documents.update(OWNER_ID, done.id, { title: 'Gata', language: 'ro' });
    await getStore().documents.update(OWNER_ID, todo.id, { title: 'De tradus', language: 'ro' });
    const { translateDocument } = await import('spine-core/translation.js');
    await translateDocument(OWNER_ID, done.id, 'de');
    held = new Promise(r => { release = r; });
    const { id } = (await app.inject({ method: 'POST', url: '/api/share-links', headers: { cookie }, payload: { scope: 'document_ids', scope_value: [done.id, todo.id], expires_days: 7, language: 'de' } })).json() as { id: string };
    expect((await listed()).find(l => l.id === id)?.preparing).toMatchObject({ done: 1, total: 2 });
    release();
    await settle(async () => !(await listed()).find(l => l.id === id)?.preparing);
  });

  it('is prepared again when the app opens if its translations were not finished, and not when they were', async () => {
    held = Promise.resolve();
    const doc = await seedDocument();
    await getStore().documents.update(OWNER_ID, doc.id, { title: 'Scrisoare', language: 'ro' });
    // Made while nothing could be translated (as when the app closed before it was done): nothing is kept.
    const saved = process.env.SPINE_TRANSLATION;
    process.env.SPINE_TRANSLATION = 'off';
    const { id } = (await app.inject({ method: 'POST', url: '/api/share-links', headers: { cookie }, payload: { scope: 'document_ids', scope_value: [doc.id], expires_days: 7, language: 'en' } })).json() as { id: string };
    await settle(async () => !(await listed()).find(l => l.id === id)?.preparing);
    expect(await getStore().translations.get(OWNER_ID, doc.id, 'en')).toBeNull();
    if (saved === undefined) delete process.env.SPINE_TRANSLATION; else process.env.SPINE_TRANSLATION = saved;

    resetChatLlm(llm);
    const publish = vi.spyOn(testShareHost, 'publish');
    const resumed = await app.inject({ method: 'POST', url: '/api/share-links/prepare', headers: { cookie } });
    expect((resumed.json() as { started: number }).started).toBeGreaterThanOrEqual(1);
    await settle(async () => !!(await getStore().translations.get(OWNER_ID, doc.id, 'en')) && !(await listed()).find(l => l.id === id)?.preparing);
    expect(await getStore().translations.get(OWNER_ID, doc.id, 'en')).not.toBeNull();
    expect(publish.mock.calls.some(c => c[0].link.id === id)).toBe(true);

    const again = await app.inject({ method: 'POST', url: '/api/share-links/prepare', headers: { cookie } });
    expect((again.json() as { started: number }).started).toBe(0);
  });

  it('puts the names on what it shares (a tag the model wrote) into the link\'s language, since its reader cannot ask a model for them', async () => {
    held = Promise.resolve();
    resetChatLlm(llm);
    const doc = await seedDocument();
    await getStore().documents.update(OWNER_ID, doc.id, { title: 'Buletin', language: 'ro' });
    const tag = `hormones-${doc.id.slice(0, 6)}`;
    await getStore().tags.setForDocument(OWNER_ID, doc.id, [tag]);
    const { id } = (await app.inject({ method: 'POST', url: '/api/share-links', headers: { cookie }, payload: { scope: 'document_ids', scope_value: [doc.id], expires_days: 7, language: 'fr' } })).json() as { id: string };
    await settle(async () => !(await listed()).find(l => l.id === id)?.preparing);
    const kept = await getStore().termTranslations.forLanguage(OWNER_ID, 'fr');
    expect(kept.find(r => r.kind === 'tag' && r.sourceText === tag)?.translated).toBe(`EN ${tag}`);
  });

  it('puts what the patient wrote for the reader into the link\'s language, and the reader\'s page gets it from what was kept (T-65)', async () => {
    held = Promise.resolve();
    const card: TranslationBundle[] = [];
    resetChatLlm({ translate: async (b: TranslationBundle) => { card.push(b); return { ...b, notes: b.notes && `IT ${b.notes}`, measurements: b.measurements.map(m => ({ id: m.id, name: `IT ${m.name}` })) }; } } as unknown as ChatLlm);
    const doc = await seedDocument();
    const overview = { by: 'Ana Invented', note: 'Control tiroidian', now: { medications: ['Levotiroxină 75 µg'], allergies: ['penicilină'], conditions: [], blood_type: '', notes: '', written_on: '2026-11-17' }, summary: false };
    const { id } = (await app.inject({ method: 'POST', url: '/api/share-links', headers: { cookie }, payload: { scope: 'document_ids', scope_value: [doc.id], expires_days: 7, language: 'it', overview } })).json() as { id: string };
    await settle(async () => !(await listed()).find(l => l.id === id)?.preparing);
    const terms = (await app.inject({ method: 'GET', url: `/api/share/${id}/terms?lang=it` })).json() as { overview: Record<string, string> };
    expect(terms.overview).toEqual({ 'Control tiroidian': 'IT Control tiroidian', 'Levotiroxină 75 µg': 'IT Levotiroxină 75 µg', 'penicilină': 'IT penicilină' });
    // The name is not translated, and nothing is asked of the model for the page in another language.
    expect(JSON.stringify(card)).not.toContain('Ana Invented');
    expect((await app.inject({ method: 'GET', url: `/api/share/${id}/terms?lang=es` })).json().overview).toEqual({});
    // The paper the owner prints for the reader says the note in the link's language too, as the page does.
    const address = await app.inject({ method: 'GET', url: `/api/share-links/${id}/address`, headers: { cookie } });
    expect(address.json().note).toBe('IT Control tiroidian');
  });

  it('asks again for a document whose answer was lost on the way (a phone drops its connections when its person looks at another app)', async () => {
    held = Promise.resolve();
    const { prepareTiming } = await import('spine-core/routes/share.js');
    const saved = prepareTiming.retryMs;
    prepareTiming.retryMs = [1, 1];
    const doc = await seedDocument();
    await getStore().documents.update(OWNER_ID, doc.id, { title: 'Pierdut', language: 'ro' });
    let lost = 1;
    resetChatLlm({ translate: async (b: TranslationBundle) => {
      if (b.title === 'Pierdut' && lost-- > 0) throw new ModelUnreachableError(new TypeError('Load failed'));
      return llm.translate(b, 'English', null, {});
    } } as unknown as ChatLlm);
    const { id } = (await app.inject({ method: 'POST', url: '/api/share-links', headers: { cookie }, payload: { scope: 'document_ids', scope_value: [doc.id], expires_days: 7, language: 'en' } })).json();
    const row = async () => (await listed()).find(l => l.id === id) as { preparing?: object; untranslated?: number } | undefined;
    await settle(async () => lost < 1 && !(await row())?.preparing);
    expect((await row())?.untranslated).toBeUndefined();
    expect(await getStore().translations.get(OWNER_ID, doc.id, 'en')).not.toBeNull();
    prepareTiming.retryMs = saved;
  });

  it('tries a document that could not be translated again, counts what still cannot, and says it on the row; "Try again" starts once more (T-66)', async () => {
    held = Promise.resolve();
    const { prepareTiming } = await import('spine-core/routes/share.js');
    const saved = prepareTiming.retryMs;
    prepareTiming.retryMs = [1, 1];
    const good = await seedDocument();
    const bad = await seedDocument();
    await getStore().documents.update(OWNER_ID, good.id, { title: 'Bun', language: 'ro' });
    await getStore().documents.update(OWNER_ID, bad.id, { title: 'Refuzat', language: 'ro' });
    let tries = 0;
    resetChatLlm({ translate: async (b: TranslationBundle) => {
      if (b.title === 'Refuzat') { tries++; throw new Error('the provider refused it'); }
      return llm.translate(b, 'English', null, {});
    } } as unknown as ChatLlm);
    const { id } = (await app.inject({ method: 'POST', url: '/api/share-links', headers: { cookie }, payload: { scope: 'document_ids', scope_value: [good.id, bad.id], expires_days: 7, language: 'en' } })).json() as { id: string };
    const row = async () => (await listed()).find(l => l.id === id) as { preparing?: { done: number; total: number }; untranslated?: number } | undefined;
    await settle(async () => (await row())?.untranslated !== undefined);
    expect(await row()).toMatchObject({ untranslated: 1 });
    expect((await row())?.preparing).toBeUndefined();
    expect(tries).toBeGreaterThanOrEqual(3);
    expect((await app.inject({ method: 'POST', url: `/api/share-links/${id}/prepare`, headers: { cookie } })).statusCode).toBe(202);
    prepareTiming.retryMs = saved;
  });
});

