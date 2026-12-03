import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { buildTestApp, loginSession } from './helpers/app.js';
import { OWNER_ID, seedDocument } from './helpers/seed.js';
import { getStore } from 'spine-core/store/index.js';

/**
 * Once the owner confirms a grouping the documents are read, and the grouping counts as confirmed only when that is over. In between, the uploads list and the upload's status say
 * so (`reading_now`, `reading`, and how far it is), so a page drawn just after the confirmation shows that the documents are being read and does not ask for the grouping again.
 */
const gate: { release: () => void; calls: number } = { release: () => undefined, calls: 0 };
vi.mock('spine-core/ingestion/document-reading.js', async importOriginal => {
  const original = await importOriginal<typeof import('spine-core/ingestion/document-reading.js')>();
  return {
    ...original,
    // The model is slow: a reading waits here until the test lets it go.
    readDocumentsOrWait: async (_user: string, ids: string[]) => {
      gate.calls += 1;
      await new Promise<void>(resolve => { gate.release = resolve; });
      return { read: ids.map(() => true), wait: null, unread: [] };
    },
  };
});

let app: Awaited<ReturnType<typeof buildTestApp>>;
let cookie: string;
beforeAll(async () => { app = await buildTestApp(); cookie = await loginSession(app); });
afterAll(async () => { gate.release(); await app.close(); });

const get = (url: string) => app.inject({ method: 'GET', url, headers: { cookie } });

describe('an upload whose documents are being read after the grouping was confirmed', () => {
  it('is listed as being read, with how far it is, from the moment the owner confirms, until it is over and the grouping is confirmed', async () => {
    const first = await seedDocument({ docType: 'lab_result', docDate: '2026-04-06', provider: null });
    const second = await seedDocument({ sourceFileId: first.sourceFileId, docType: 'lab_result', docDate: '2026-04-07', provider: null, withPage: false });
    for (const d of [first, second]) await getStore().documents.update(OWNER_ID, d.id, { needs_reading: true });
    await getStore().sourceFiles.setGroupingConfirmed(OWNER_ID, first.sourceFileId, false);
    const entry = async () => ((await get('/api/source-files')).json() as Array<Record<string, unknown>>).find(u => u.id === first.sourceFileId)!;

    // Before the owner confirms: a question, nothing is being read.
    expect(await entry()).toMatchObject({ grouping_confirmed: false, reading_now: false, reading_progress: null });

    const confirm = await app.inject({ method: 'POST', url: `/api/source-files/${first.sourceFileId}/grouping/confirm`, headers: { cookie }, payload: {} });
    expect(confirm.statusCode).toBe(202);
    // At once, in the list as in the status: the decision is recorded (the question does not come back) and the documents are being read, and none is in the timeline yet.
    expect(await entry()).toMatchObject({ grouping_confirmed: true, reading_now: true, reading_progress: { read: 0, documents: 2 } });
    expect((await get(`/api/source-files/${first.sourceFileId}/status`)).json()).toMatchObject({ grouping_confirmed: true, reading: true, reading_progress: { read: 0, documents: 2 } });
    const inTimeline = async () => ((await get('/api/documents?limit=50')).json().documents ?? (await get('/api/documents?limit=50')).json() as Array<{ id: string }>).filter((d: { id: string }) => d.id === first.id || d.id === second.id);
    expect(await inTimeline()).toHaveLength(0);

    // The model answers; the documents are read and the reading is over.
    gate.release();
    await vi.waitFor(async () => { expect(await entry()).toMatchObject({ grouping_confirmed: true, reading_now: false, reading_progress: null }); }, { timeout: 5000 });
    expect((await get(`/api/source-files/${first.sourceFileId}/status`)).json()).toMatchObject({ grouping_confirmed: true, reading: false, reading_progress: null });
  });
});
