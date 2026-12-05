import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import { v4 as uuidv4 } from 'uuid';
import { buildTestApp, loginAs, loginSession } from './helpers/app.js';
import { createTestUser, seedPage, seedSourceFile, OWNER_ID } from './helpers/seed.js';
import { getStore, getAccountsStore } from 'spine-core/store/index.js';
import { buildExtractionPrompt } from 'spine-core/llm/prompts.js';
import { knownTestNames, rereadDocument } from 'spine-core/ingestion/document-reading.js';
import { joinSameTests } from 'spine-core/matching/same-tests.js';
import { nameSuggestion } from 'spine-core/matching/similar.js';

const mockExtractFields = vi.hoisted(() => vi.fn());
vi.mock('spine-core/ingestion/extraction.js', () => ({ extractFields: mockExtractFields }));

let app: Awaited<ReturnType<typeof buildTestApp>>;
let cookie: string;
beforeAll(async () => { app = await buildTestApp(); cookie = await loginSession(app); });
afterAll(async () => { await app.close(); });
beforeEach(() => { mockExtractFields.mockReset(); });

const tag = () => uuidv4().slice(0, 6);
const post = (url: string, payload: object, c = cookie) => app.inject({ method: 'POST', url, payload, headers: { cookie: c } });
const get = (url: string, c = cookie) => app.inject({ method: 'GET', url, headers: { cookie: c } });

async function doc(userId = OWNER_ID, date = '2026-05-12', text = 'Hemoglobina 13,5') {
  const sf = await seedSourceFile({ userId, status: 'done' });
  const pageId = await seedPage(sf, { userId, pageNumber: 1, rawText: text });
  const id = uuidv4();
  await getStore().documents.create(userId, { id, sourceFileId: sf, pageStart: 1, pageEnd: 1, title: 'Lab', docDate: date });
  return { id, pageId };
}
async function value(userId: string, d: { id: string; pageId: string }, canonical: string, v = '1', unit = 'mg/dL', on = '2026-05-12') {
  await getStore().measurements.create(userId, {
    id: uuidv4(), documentId: d.id, pageId: d.pageId, name: canonical, canonical, valueText: v, valueNum: Number(v), unit,
    refLow: null, refHigh: null, flag: null, takenOn: on, sourceSnippet: null, bbox: null, confidence: null,
  });
}
const reading = (canonical: string) => ({
  title: 't', doc_date: '2026-05-12', provider: null, doc_type: 'lab_result' as const, ai_summary: 's', suggested_tags: [], doctors: [], fields: [],
  measurements: [{ name: 'Hormon tireostimulant', canonical, value: '3.10', unit: 'uUI/mL', ref_low: null, ref_high: null, flag: null, date: null, source_snippet: 'x', page_number: 1, confidence: 1 }],
});
const names = async (userId = OWNER_ID) => (await getStore().measurements.names(userId)).map(n => n.canonical);

describe('taking a join back', () => {
  it('lists what was joined into a test, and "Separate" files those values under their own test again, and later documents too', async () => {
    const a = `free t4 ${tag()}`, b = `ft4 ${tag()}`, c = `wbc ${tag()}`;
    await value(OWNER_ID, await doc(), a, '1.1', 'ng/dL', '2026-01-01');
    await value(OWNER_ID, await doc(), b, '1.2', 'ng/dL', '2026-03-01');
    await value(OWNER_ID, await doc(), c, '6.1', '10^3/uL', '2026-04-01');
    expect((await post('/api/measurements/merge', { from: b, into: a })).statusCode).toBe(200);
    expect((await post('/api/measurements/merge', { from: c, into: a })).statusCode).toBe(200);
    const joined = (await get(`/api/measurements/series?name=${encodeURIComponent(a)}`)).json() as { points: unknown[]; joined: Array<{ canonical: string; count: number }> };
    expect(joined.points).toHaveLength(3);
    expect(joined.joined.map(j => [j.canonical, j.count]).sort()).toEqual([[b, 1], [c, 1]].sort());

    const res = await post('/api/measurements/separate', { name: a, part: c });
    expect(res.json()).toEqual({ moved: 1, canonical: c });
    expect(await names()).toEqual(expect.arrayContaining([a, c]));
    expect((await get(`/api/measurements/series?name=${encodeURIComponent(a)}`)).json()).toMatchObject({ joined: [{ canonical: b }] });
    // A later document that uses the separated name is no longer filed under the other.
    expect(await getStore().measurements.resolveCanonical(OWNER_ID, c)).toBe(c);
    expect(await getStore().measurements.resolveCanonical(OWNER_ID, b)).toBe(a);
    expect((await post('/api/measurements/separate', { name: a, part: c })).statusCode).toBe(404);
  });

  it('remembers where a value read later came from, when a remembered join filed it, so that join can be taken back too', async () => {
    const a = `tsh ${tag()}`, b = `tirotropina ${tag()}`;
    const d = await doc();
    await value(OWNER_ID, d, a); await value(OWNER_ID, await doc(), b);
    await post('/api/measurements/merge', { from: b, into: a });
    mockExtractFields.mockResolvedValueOnce(reading(b));
    expect(await rereadDocument(OWNER_ID, d.id)).toBe(true);
    const joined = (await get(`/api/measurements/series?name=${encodeURIComponent(a)}`)).json() as { joined: Array<{ canonical: string; count: number }> };
    expect(joined.joined).toEqual([expect.objectContaining({ canonical: b, count: 2 })]);
  });

  it('names a test by the name most of its values carry, not by its newest', async () => {
    const t = `hemoglobin ${tag()}`;
    const user = (await createTestUser(`names-${tag()}@spine.test`)).id;
    const make = async (name: string, on: string) => {
      const d = await doc(user);
      await getStore().measurements.create(user, { id: uuidv4(), documentId: d.id, pageId: d.pageId, name, canonical: t, valueText: '13', valueNum: 13, unit: 'g/dL', refLow: null, refHigh: null, flag: null, takenOn: on, sourceSnippet: null, bbox: null, confidence: null });
    };
    await make('Hemoglobina', '2025-01-01'); await make('Hemoglobina', '2025-06-01'); await make('HGB', '2026-01-01');
    expect((await getStore().measurements.names(user)).find(n => n.canonical === t)).toMatchObject({ name: 'Hemoglobina', latest_taken_on: '2026-01-01' });
  });
});

describe('joining by itself what is shown as one test', () => {
  const shown = async (user: string, d: { id: string; pageId: string }, name: string, canonical: string, unit: string, on: string) =>
    getStore().measurements.create(user, { id: uuidv4(), documentId: d.id, pageId: d.pageId, name, canonical, valueText: '1', valueNum: 1, unit, refLow: null, refHigh: null, flag: null, takenOn: on, sourceSnippet: null, bbox: null, confidence: null });

  it('joins two rows with one shown name and unit from different papers, never two that share a paper, and never a pair separated', async () => {
    const user = (await createTestUser(`join-${tag()}@spine.test`)).id;
    const a = await doc(user, '2025-01-01'), b = await doc(user, '2025-06-01'), c = await doc(user, '2026-01-01');
    await shown(user, a, 'Tirotropină (TSH)', 'thyroid stimulating hormone', 'μUI/mL', '2025-01-01');
    await shown(user, a, 'Tirotropină (TSH)', 'thyroid stimulating hormone', 'μUI/mL', '2025-01-01');
    await shown(user, b, 'Tirotropină (TSH)', 'thyrotropin', 'μUI/mL', '2025-06-01');
    // Systolic and diastolic: one shown name, one unit, always on the same paper.
    for (const d of [a, b, c]) { await shown(user, d, 'TA', 'blood pressure systolic', 'mmHg', '2025-01-01'); await shown(user, d, 'TA', 'blood pressure diastolic', 'mmHg', '2025-01-01'); }
    // What the store says is printed together: each pair once, in name order, and only pairs that share a paper.
    expect((await getStore().measurements.testsTogether(user)).map(p => p.join(' + ')).sort()).toEqual([
      'blood pressure diastolic + blood pressure systolic',
      'blood pressure diastolic + thyroid stimulating hormone',
      'blood pressure diastolic + thyrotropin',
      'blood pressure systolic + thyroid stimulating hormone',
      'blood pressure systolic + thyrotropin',
    ]);
    const joined = await joinSameTests(user);
    expect(joined).toEqual([{ name: 'Tirotropină (TSH)', values: 1 }]);
    const after = (await getStore().measurements.names(user)).map(n => n.canonical).sort();
    expect(after).toEqual(['blood pressure diastolic', 'blood pressure systolic', 'thyroid stimulating hormone']);

    // Separated by the owner: not joined again.
    const who = await (async () => { const acc = await createTestUser(`sep-${tag()}@spine.test`); return { id: acc.id, cookie: await loginAs(app, acc.email, acc.password) }; })();
    const x = await doc(who.id, '2025-01-01'), y = await doc(who.id, '2025-06-01');
    await shown(who.id, x, 'FT4', 'free t4', 'ng/dL', '2025-01-01');
    await shown(who.id, y, 'FT4', 'free thyroxine', 'ng/dL', '2025-06-01');
    expect(await joinSameTests(who.id)).toHaveLength(1);
    const kept = (await getStore().measurements.names(who.id))[0]!.canonical;
    const part = kept === 'free t4' ? 'free thyroxine' : 'free t4';
    expect((await post('/api/measurements/separate', { name: kept, part }, who.cookie)).statusCode).toBe(200);
    expect(await joinSameTests(who.id)).toEqual([]);
    expect((await getStore().measurements.names(who.id))).toHaveLength(2);
  });

  it('joins a test shown under one name and unit when a short upload is read at once, before anyone confirms a grouping', async () => {
    const user = (await createTestUser(`short-${tag()}@spine.test`)).id;
    await shown(user, await doc(user, '2025-01-01'), 'Tirotropină (TSH)', 'thyrotropin', 'μUI/mL', '2025-01-01');
    // A one-document upload: the pipeline reads it with `confirm`, and nothing has recorded the confirmation yet.
    const upload = await seedSourceFile({ userId: user, status: 'done' });
    await getStore().sourceFiles.setGroupingConfirmed(user, upload, false);
    await seedPage(upload, { userId: user, pageNumber: 1, rawText: 'Tirotropină (TSH) 3.10 μUI/mL' });
    await getStore().documents.create(user, { id: uuidv4(), sourceFileId: upload, pageStart: 1, pageEnd: 1, needsReading: true });
    mockExtractFields.mockResolvedValueOnce({ ...reading('thyroid stimulating hormone'), measurements: [{ ...reading('').measurements[0]!, name: 'Tirotropină (TSH)', canonical: 'thyroid stimulating hormone', unit: 'μUI/mL', date: '2026-02-01' }] });
    const { readUpload } = await import('spine-core/ingestion/read-upload.js');
    expect((await readUpload(user, upload, true)).status).toBe('done');
    expect(await names(user)).toHaveLength(1);
  });

  it('asks whether two names of one common test are one, and does not join them by itself', async () => {
    expect(nameSuggestion('test', 'thyrotropin', 'tsh')).toEqual({ reason: 'synonym', strength: 'likely' });
    expect(nameSuggestion('test', 'free thyroxine', 'free t4')).toEqual({ reason: 'synonym', strength: 'likely' });
    expect(nameSuggestion('test', 'urine glucose', 'glucose')).toBeNull();
    expect(nameSuggestion('test', 'neutrophils percentage', 'neutrophils absolute')).toBeNull();
  });
});

describe('merging two names for one test', () => {
  it('moves every value to the other name and lists them as one test', async () => {
    const a = `tsh-${tag()}`, b = `thyroid stimulating hormone ${tag()}`;
    await value(OWNER_ID, await doc(), a, '2.8', 'uIU/mL', '2026-01-01');
    await value(OWNER_ID, await doc(), b, '3.1', 'uIU/mL', '2026-06-01');
    const res = await post('/api/measurements/merge', { from: a, into: b });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, canonical: b });

    expect(await names()).not.toContain(a);
    const series = (await get(`/api/measurements/series?name=${encodeURIComponent(b)}`)).json() as { points: Array<{ value_text: string }> };
    expect(series.points.map(p => p.value_text)).toEqual(['2.8', '3.1']);
    expect((await get(`/api/measurements/series?name=${encodeURIComponent(a)}`)).statusCode).toBe(404);
  });

  it('is case-insensitive about the names it is given', async () => {
    const a = `abc-${tag()}`, b = `xyz-${tag()}`;
    await value(OWNER_ID, await doc(), a); await value(OWNER_ID, await doc(), b);
    expect((await post('/api/measurements/merge', { from: ` ${a.toUpperCase()} `, into: b.toUpperCase() })).statusCode).toBe(200);
  });

  it('remembers the old name, so a later reading that uses it is filed under the new one', async () => {
    const a = `tsh-${tag()}`, b = `thyroid stimulating hormone ${tag()}`;
    await value(OWNER_ID, await doc(), a); await value(OWNER_ID, await doc(), b);
    await post('/api/measurements/merge', { from: a, into: b });

    const later = await doc();
    mockExtractFields.mockResolvedValue(reading(a)); // the model says the old name again
    expect(await rereadDocument(OWNER_ID, later.id)).toBe(true);
    expect((await getStore().measurements.listForDocument(OWNER_ID, later.id)).map(m => m.canonical)).toEqual([b]);
  });

  it('follows a chain: merging into a name that was itself merged still ends at the last one', async () => {
    const a = `a-${tag()}`, b = `b-${tag()}`, c = `c-${tag()}`;
    for (const n of [a, b, c]) await value(OWNER_ID, await doc(), n);
    await post('/api/measurements/merge', { from: a, into: b });
    await post('/api/measurements/merge', { from: b, into: c });
    expect(await getStore().measurements.resolveCanonical(OWNER_ID, a)).toBe(c); // a's alias was repointed, not left at b
    expect(await getStore().measurements.resolveCanonical(OWNER_ID, b)).toBe(c);
    expect(await getStore().measurements.resolveCanonical(OWNER_ID, c)).toBe(c);
  });

  it('files an edit that renames a test under its merged name', async () => {
    const a = `tsh-${tag()}`, b = `thyroid stimulating hormone ${tag()}`;
    await value(OWNER_ID, await doc(), a); const target = await doc(); await value(OWNER_ID, target, b);
    await post('/api/measurements/merge', { from: a, into: b });

    const mine = await doc(); await value(OWNER_ID, mine, `other-${tag()}`);
    const row = (await getStore().measurements.listForDocument(OWNER_ID, mine.id))[0];
    const res = await app.inject({ method: 'PATCH', url: `/api/documents/${mine.id}`, headers: { cookie }, payload: { measurements: {
      update: [{ id: row.id, name: a, canonical: '', value: '5' }],
      add: [{ name: a, value: '6', page_id: mine.pageId }],
    } } });
    expect(res.statusCode).toBe(200);
    expect((await getStore().measurements.listForDocument(OWNER_ID, mine.id)).map(m => m.canonical)).toEqual([b, b]);
  });

  it.each([
    ['nothing to merge', {}],
    ['a missing name', { from: 'x' }],
    ['names that are not text', { from: 5, into: 6 }],
    ['the same test twice', { from: 'same', into: 'SAME' }],
  ])('refuses %s', async (_n, body) => {
    expect((await post('/api/measurements/merge', body)).statusCode).toBe(400);
  });

  it('answers not found for a test the user does not have, and changes nothing', async () => {
    const a = `real-${tag()}`;
    await value(OWNER_ID, await doc(), a);
    expect((await post('/api/measurements/merge', { from: a, into: 'no-such-test' })).statusCode).toBe(404);
    expect((await post('/api/measurements/merge', { from: 'no-such-test', into: a })).statusCode).toBe(404);
    expect(await names()).toContain(a);
    expect(await getStore().measurements.resolveCanonical(OWNER_ID, 'no-such-test')).toBe('no-such-test');
  });

  it('never touches another user’s tests or aliases, and the same name means nothing to them', async () => {
    const other = await createTestUser(`mg-${uuidv4()}@spine.test`);
    const a = `shared-${tag()}`, b = `target-${tag()}`;
    await value(OWNER_ID, await doc(), a); await value(OWNER_ID, await doc(), b);
    await value(other.id, await doc(other.id), a);

    // Merging is by name within the caller's own archive: the other user has no `b`, so cannot merge into it.
    const theirs = await loginAs(app, other.email);
    expect((await post('/api/measurements/merge', { from: a, into: b }, theirs)).statusCode).toBe(404);
    expect(await names(other.id)).toContain(a);

    await post('/api/measurements/merge', { from: a, into: b });
    expect(await names(other.id)).toContain(a);                    // still theirs, still under that name
    expect(await names(other.id)).not.toContain(b);
    expect(await getStore().measurements.resolveCanonical(other.id, a)).toBe(a); // my alias is not theirs
  });

  it('is removed with the user', async () => {
    const other = await createTestUser(`del-${uuidv4()}@spine.test`);
    const a = `a-${tag()}`, b = `b-${tag()}`;
    await value(other.id, await doc(other.id), a); await value(other.id, await doc(other.id), b);
    await getStore().measurements.mergeTests(other.id, a, b);
    await expect(getAccountsStore().users.delete(other.id)).resolves.toBeUndefined();
    expect(await getStore().measurements.resolveCanonical(other.id, a)).toBe(a);
  });

  it('needs a session', async () => {
    expect((await app.inject({ method: 'POST', url: '/api/measurements/merge', payload: { from: 'a', into: 'b' } })).statusCode).toBe(401);
  });
});

describe('telling the model which tests already exist', () => {
  it('names them in the prompt, with the instruction to reuse one', () => {
    const prompt = buildExtractionPrompt('--- page 1 ---\ntext', ['hemoglobin', 'ldl cholesterol']);
    expect(prompt).toContain('Tests already in this person\'s archive (canonical names): hemoglobin, ldl cholesterol.');
    expect(prompt).toMatch(/use that exact name as its canonical/);
  });
  it('says nothing about it when the archive has no tests yet', () => {
    expect(buildExtractionPrompt('text')).not.toMatch(/already in this person/);
    expect(buildExtractionPrompt('text', [])).not.toMatch(/already in this person/);
  });

  it('sends the user’s own test names with a reading, most-used first, and nobody else’s', async () => {
    const other = await createTestUser(`kn-${uuidv4()}@spine.test`);
    // Alphabetical order and insertion order both put `rare` first, so only the count can put `common` ahead.
    const rare = `aaa-rare-${tag()}`, common = `zzz-common-${tag()}`, secret = `secret-${tag()}`;
    await value(OWNER_ID, await doc(), rare);
    for (let i = 0; i < 3; i++) await value(OWNER_ID, await doc(), common);
    await value(other.id, await doc(other.id), secret);

    const target = await doc();
    mockExtractFields.mockResolvedValue(reading(common));
    await rereadDocument(OWNER_ID, target.id);
    const sent = mockExtractFields.mock.calls[0][1] as string[];
    expect(sent.indexOf(common)).toBeGreaterThanOrEqual(0);
    expect(sent.indexOf(common)).toBeLessThan(sent.indexOf(rare));
    expect(sent).not.toContain(secret);
  });

  it('keeps the list to a small share of the context window, and a fixed number of names', async () => {
    const user = await createTestUser(`cap-${uuidv4()}@spine.test`);
    const d = await doc(user.id);
    for (let i = 0; i < 350; i++) await value(user.id, d, `a-test-with-a-fairly-long-name-${i}`);
    const list = await knownTestNames(user.id);
    expect(list.length).toBe(300);
    expect(list.join(', ').length).toBeLessThanOrEqual(300_000 * 0.05);

  });

  it('stops at a character budget before the count cap when names are long', async () => {
    const user = await createTestUser(`chars-${uuidv4()}@spine.test`);
    const d = await doc(user.id);
    for (let i = 0; i < 250; i++) await value(user.id, d, `${'x'.repeat(78)}${String(i).padStart(2, '0')}`); // 80 characters each
    const list = await knownTestNames(user.id);
    expect(list.length).toBeLessThan(250);
    expect(list.length).toBeGreaterThan(150);
    expect(list.join(', ').length).toBeLessThanOrEqual(300_000 * 0.05);
  });

  it('is empty for a user with no values', async () => {
    const user = await createTestUser(`none-${uuidv4()}@spine.test`);
    expect(await knownTestNames(user.id)).toEqual([]);
  });
});
