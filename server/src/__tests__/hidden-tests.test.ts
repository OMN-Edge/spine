import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { v4 as uuidv4 } from 'uuid';
import { buildTestApp, loginAs, loginSession } from './helpers/app.js';
import { createTestUser, seedPage, seedSourceFile, OWNER_ID } from './helpers/seed.js';
import { getStore } from 'spine-core/store/index.js';
import { joinSameTests } from 'spine-core/matching/same-tests.js';
import { sharedTestNames } from 'spine-core/chat/share-tests.js';

/** A test the owner keeps off Trends (docs/scenarios.md, 4.2b): off the list with what later documents add, its values still on their documents. */
let app: Awaited<ReturnType<typeof buildTestApp>>;
let cookie: string;
beforeAll(async () => { app = await buildTestApp(); cookie = await loginSession(app); });
afterAll(async () => { await app.close(); });

const post = (url: string, payload: object, c: string | null = cookie) => app.inject({ method: 'POST', url, payload, headers: c ? { cookie: c } : {} });
const hide = (name: string, hidden = true) => post('/api/measurements/hide', { name, hidden });
const tag = () => uuidv4().slice(0, 6);
async function value(canonical: string, o: { userId?: string; name?: string } = {}) {
  const userId = o.userId ?? OWNER_ID;
  const sf = await seedSourceFile({ userId, status: 'done' });
  const pageId = await seedPage(sf, { userId, pageNumber: 1, rawText: 'T 36,6' });
  const id = uuidv4();
  await getStore().documents.create(userId, { id, sourceFileId: sf, pageStart: 1, pageEnd: 1, title: 'Visit', docDate: '2026-05-12' });
  await getStore().measurements.create(userId, {
    id: uuidv4(), documentId: id, pageId, name: o.name ?? canonical, canonical, valueText: '36.6', valueNum: 36.6, unit: '°C',
    refLow: null, refHigh: null, flag: null, takenOn: '2026-05-12', sourceSnippet: null, bbox: null, confidence: null,
  });
  return id;
}
const listed = async () => new Map(((await app.inject({ url: '/api/measurements', headers: { cookie } })).json() as Array<{ canonical: string; hidden: boolean; count: number }>).map(n => [n.canonical, n]));

describe('a test hidden from Trends', () => {
  it('is marked hidden with what a later document adds, keeps its values on their documents, and can be shown again', async () => {
    const t = `temperature ${tag()}`, other = `sodium ${tag()}`;
    const doc = await value(t); await value(other);
    expect((await listed()).get(t)).toMatchObject({ hidden: false });
    expect((await hide(t.toUpperCase())).statusCode).toBe(200);
    await value(t);
    expect((await listed()).get(t)).toMatchObject({ hidden: true, count: 2 });
    expect((await listed()).get(other)).toMatchObject({ hidden: false });
    expect((await getStore().measurements.listForDocument(OWNER_ID, doc)).map(m => m.canonical)).toEqual([t]);
    // A share is told which to leave out by the same mark.
    const shared = await sharedTestNames(OWNER_ID, [(await getStore().documents.findFor(OWNER_ID, doc))!]);
    expect(shared).toMatchObject([{ canonical: t, hidden: true }]);
    expect((await hide(t, false)).statusCode).toBe(200);
    expect((await listed()).get(t)).toMatchObject({ hidden: false });
  });

  it('stays hidden under a new name, and joined by hand is as the test it joins', async () => {
    const a = `temp ${tag()}`, b = `body temp ${tag()}`, c = `fever ${tag()}`;
    await value(a); await value(c);
    await hide(a);
    await post('/api/measurements/rename', { from: a, to: b });
    expect((await listed()).get(b)).toMatchObject({ hidden: true });
    await post('/api/measurements/merge', { from: b, into: c });
    expect((await listed()).get(c)).toMatchObject({ hidden: false, count: 2 });
    expect(await getStore().measurements.hiddenTests(OWNER_ID)).not.toContain(b);
  });

  it('stays hidden when its values are deleted and a later document brings another', async () => {
    const t = `temp ${tag()}`;
    await value(t);
    await hide(t);
    expect((await app.inject({ method: 'DELETE', url: `/api/measurements?name=${encodeURIComponent(t)}`, headers: { cookie } })).statusCode).toBe(200);
    expect((await listed()).has(t)).toBe(false);
    await value(t);
    expect((await listed()).get(t)).toMatchObject({ hidden: true, count: 1 });
  });

  it('is not brought back by the join an upload makes by itself', async () => {
    const id = tag(), a = `t ${id}`, b = `temperature ${id}`, name = `Temperatura ${id}`;
    await value(a, { name }); await value(b, { name }); await value(b, { name });
    await hide(a);
    await joinSameTests(OWNER_ID);
    expect((await listed()).get(b)).toMatchObject({ hidden: true, count: 3 });
  });

  it('refuses a test the person does not have, a call that does not say which, and a call with no session, and is one person’s own', async () => {
    const t = `pulse ${tag()}`;
    await value(t);
    expect((await hide(`none ${tag()}`)).statusCode).toBe(404);
    expect((await post('/api/measurements/hide', { name: t })).statusCode).toBe(400);
    expect((await post('/api/measurements/hide', { name: t, hidden: true }, null)).statusCode).toBe(401);
    const them = await createTestUser(`hider-${tag()}@spine.test`);
    const theirs = await loginAs(app, them.email, them.password);
    expect((await post('/api/measurements/hide', { name: t, hidden: true }, theirs)).statusCode).toBe(404);
    await value(t, { userId: them.id });
    expect((await post('/api/measurements/hide', { name: t, hidden: true }, theirs)).statusCode).toBe(200);
    expect((await listed()).get(t)).toMatchObject({ hidden: false });
  });
});
