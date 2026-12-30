import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdirSync, rmSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { randomBytes } from 'crypto';
import { buildTestApp, loginAs, loginSession } from './helpers/app.js';
import { createTestUser } from './helpers/seed.js';
import { MAX_KEPT_BYTES, PIECE_BYTES } from 'spine-core/routes/kept-files.js';

/**
 * A file kept and not read, such as a scan a clinic sent with a visit (docs/integrations.md, "A large file in a visit"): started with its size, taken a
 * piece at a time (each a file of the vault, never more than a piece in hand), listed once every piece is in, read back piece by piece, and deleted
 * with all of them. The owner's alone. Invented names and bytes.
 */
let app: Awaited<ReturnType<typeof buildTestApp>>;
let cookie: string;
let other: string;
const dir = join(tmpdir(), `spine-kept-${Date.now()}`);

beforeAll(async () => {
  mkdirSync(dir, { recursive: true });
  process.env.DATA_DIR = dir;
  app = await buildTestApp({ pieceLimit: PIECE_BYTES + 1024 });
  cookie = await loginSession(app);
  await createTestUser('other-kept@example.com');
  other = await loginAs(app, 'other-kept@example.com');
});
afterAll(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });

const B = 'KeptBoundary';
const form = (bytes: Buffer) => Buffer.concat([
  Buffer.from(`--${B}\r\nContent-Disposition: form-data; name="piece"; filename="piece"\r\nContent-Type: application/octet-stream\r\n\r\n`), bytes, Buffer.from(`\r\n--${B}--`),
]);
const ID = 'study-0123456789abcdef';
const start = (id: string, size: number, who = cookie) => app.inject({ method: 'POST', url: '/api/kept-files', headers: { cookie: who }, payload: { id, name: 'cbct-exemplu.zip', type: 'application/zip', size, sent_by: 'Cabinet Dr. Exemplu via Mesiodens', sent_at: '2026-12-09T10:00:00.000Z' } });
const piece = (id: string, n: number, bytes: Buffer, who = cookie) => app.inject({ method: 'POST', url: `/api/kept-files/${id}/pieces/${n}`, headers: { cookie: who, 'content-type': `multipart/form-data; boundary=${B}` }, payload: form(bytes) });

describe('kept files', () => {
  const size = PIECE_BYTES + 1000;
  const first = randomBytes(PIECE_BYTES);
  const second = randomBytes(1000);

  it('starts a file, takes its pieces, lists it once whole, and reads each piece back byte for byte', async () => {
    const started = await start(ID, size);
    expect(started.statusCode).toBe(200);
    expect(started.json()).toMatchObject({ file: { id: ID, pieces: 2, size, state: 'saving', name: 'cbct-exemplu.zip' }, held: [] });
    // Not listed as whole before every piece is in, and not finished with one missing.
    expect((await app.inject({ method: 'POST', url: `/api/kept-files/${ID}/finish`, headers: { cookie } })).json()).toMatchObject({ code: 'incomplete', held: [] });
    expect((await piece(ID, 0, first)).json()).toMatchObject({ ok: true, n: 0, size: PIECE_BYTES });
    expect((await app.inject({ method: 'POST', url: `/api/kept-files/${ID}/finish`, headers: { cookie } })).json()).toMatchObject({ code: 'incomplete', held: [0] });
    // A page reload: started again with the same id, it says which pieces it holds, and the rest follow.
    expect((await start(ID, size)).json()).toMatchObject({ held: [0] });
    expect((await piece(ID, 1, second)).statusCode).toBe(200);
    const done = await app.inject({ method: 'POST', url: `/api/kept-files/${ID}/finish`, headers: { cookie } });
    expect(done.json()).toMatchObject({ file: { state: 'ready', sent_by: 'Cabinet Dr. Exemplu via Mesiodens' } });
    const listed = (await app.inject({ method: 'GET', url: '/api/kept-files', headers: { cookie } })).json().files;
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ id: ID, size, pieces: 2, state: 'ready' });
    const back0 = await app.inject({ method: 'GET', url: `/api/kept-files/${ID}/pieces/0`, headers: { cookie } });
    const back1 = await app.inject({ method: 'GET', url: `/api/kept-files/${ID}/pieces/1`, headers: { cookie } });
    expect(back0.rawPayload.equals(first)).toBe(true);
    expect(back1.rawPayload.equals(second)).toBe(true);
    expect(back0.headers['content-length']).toBe(String(PIECE_BYTES));
  });

  it('refuses a piece of the wrong size, and a piece that is not there to read', async () => {
    const id = 'study-wrongsize-000001';
    await start(id, PIECE_BYTES + 5);
    expect((await piece(id, 0, randomBytes(100))).json()).toMatchObject({ code: 'piece' });
    expect((await piece(id, 1, randomBytes(6))).json()).toMatchObject({ code: 'piece' });
    expect((await piece(id, 2, randomBytes(5))).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/api/kept-files/${id}/pieces/0`, headers: { cookie } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/api/kept-files', headers: { cookie } })).json().files.find((f: { id: string }) => f.id === id).state).toBe('saving');
  });

  it('is the owner’s alone, and deleting it removes every piece', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/kept-files', headers: { cookie: other } })).json().files).toEqual([]);
    expect((await app.inject({ method: 'GET', url: `/api/kept-files/${ID}/pieces/0`, headers: { cookie: other } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'DELETE', url: `/api/kept-files/${ID}`, headers: { cookie: other } })).statusCode).toBe(404);
    expect(existsSync(join(dir, 'kept'))).toBe(true);
    // Its entry among the documents, made when it was started, goes with it, even removed at once while the entry is still being made.
    const entry = (await app.inject({ method: 'GET', url: `/api/kept-files/${ID}`, headers: { cookie } })).json().file.source_file_id as string;
    expect(entry).toBeTruthy();
    expect((await app.inject({ method: 'DELETE', url: `/api/kept-files/${ID}`, headers: { cookie } })).json()).toEqual({ ok: true });
    expect((await app.inject({ method: 'GET', url: `/api/source-files/${entry}`, headers: { cookie } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/api/kept-files/${ID}/pieces/0`, headers: { cookie } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/api/kept-files', headers: { cookie } })).json().files.map((f: { id: string }) => f.id)).not.toContain(ID);
  });

  it('refuses a start that is not in form, one past what a kept file can be, and an id of another file', async () => {
    expect((await start('short', 10)).json()).toMatchObject({ code: 'invalid' });
    // How large a study may be is the server's setting (SPINE_INBOX_STUDY_MB): the device takes one past 2 GiB, in as many pieces as its size makes.
    const large = 5 * 1024 * 1024 * 1024 + 7;
    expect((await start('study-large-000000001', large)).json()).toMatchObject({ file: { size: large, pieces: Math.ceil(large / PIECE_BYTES), state: 'saving' } });
    expect((await start('study-toolarge-0000001', MAX_KEPT_BYTES + 1)).json()).toMatchObject({ code: 'invalid' });
    expect((await start('study-nosize-00000001', 0)).json()).toMatchObject({ code: 'invalid' });
    await start('study-again-000000001', 1000);
    expect((await start('study-again-000000001', 2000)).json()).toMatchObject({ code: 'exists' });
  });
  it('keeps an offer until the person takes the file in, refuses pieces until then, and drops the offer once the file is whole', async () => {
    const id = 'study-offered-00000001';
    const offer = { inbox: 'inbox-of-sofia-0001', study: 'srv-study-0123456789ab', key: 'k'.repeat(43), hash: 'h'.repeat(43), chunks: 1, sealed: 1100 };
    const make = (body: object, who = cookie) => app.inject({ method: 'POST', url: '/api/kept-files', headers: { cookie: who }, payload: { id, name: 'scan.dcm', type: 'application/dicom', size: 1000, sent_by: 'Cabinet Dr. Exemplu via Mesiodens', sent_at: '2026-12-09T10:00:00.000Z', ...body } });
    expect((await make({ offer: { ...offer, key: 'short' } })).json()).toMatchObject({ code: 'invalid' });
    expect((await make({ offer: { ...offer, sealed: 900 } })).json()).toMatchObject({ code: 'invalid' });
    const offered = await make({ offer });
    expect(offered.json()).toMatchObject({ file: { id, state: 'offered', offer }, held: [] });
    // Offered: listed with what taking it in needs, but nothing is accepted before the person says so.
    expect((await piece(id, 0, randomBytes(1000))).json()).toMatchObject({ code: 'offered' });
    expect((await app.inject({ method: 'POST', url: `/api/kept-files/${id}/finish`, headers: { cookie } })).json()).toMatchObject({ code: 'offered' });
    expect((await app.inject({ method: 'POST', url: `/api/kept-files/${id}/accept`, headers: { cookie: other } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: `/api/kept-files/${id}/accept`, headers: { cookie } })).json()).toMatchObject({ file: { id, state: 'saving', offer } });
    expect((await piece(id, 0, randomBytes(1000))).json()).toMatchObject({ ok: true });
    expect((await app.inject({ method: 'POST', url: `/api/kept-files/${id}/finish`, headers: { cookie } })).json()).toMatchObject({ file: { state: 'ready', offer: null } });
    // Declined or removed: the file and every piece go.
    expect((await app.inject({ method: 'DELETE', url: `/api/kept-files/${id}`, headers: { cookie } })).json()).toEqual({ ok: true });
  });

  it('keeps what Spine is to be told of a file taken in until the device has told it, and only that: the inbox, the study and the visit, never the key', async () => {
    const id = 'study-untold-0000001';
    const delivery = '0f6a1c2e-9d3b-4c8a-8e51-3b7f2a9d4c10';
    const offer = { inbox: 'inbox-of-sofia-0001', study: 'srv-study-untold-0123', key: 'k'.repeat(43), hash: 'h'.repeat(43), chunks: 1, sealed: 1100, delivery };
    await app.inject({ method: 'POST', url: '/api/kept-files', headers: { cookie }, payload: { id, name: 'scan.dcm', type: 'application/dicom', size: 1000, sent_by: 'Cabinet Dr. Exemplu', sent_at: '2026-12-09T10:00:00.000Z', offer } });
    await app.inject({ method: 'POST', url: `/api/kept-files/${id}/accept`, headers: { cookie } });
    expect((await piece(id, 0, randomBytes(1000))).json()).toMatchObject({ ok: true });
    const done = (await app.inject({ method: 'POST', url: `/api/kept-files/${id}/finish`, headers: { cookie } })).json();
    expect(done.file).toMatchObject({ state: 'ready', offer: null, untold: { inbox: offer.inbox, study: offer.study, delivery } });
    expect(JSON.stringify(done.file.untold)).not.toContain(offer.key);
    // Listed as untold at every look until the device says it has told Spine; nobody else can say it.
    expect(((await app.inject({ method: 'GET', url: '/api/kept-files', headers: { cookie } })).json().files as Array<{ id: string; untold: unknown }>).find(f => f.id === id)!.untold).toMatchObject({ study: offer.study });
    expect((await app.inject({ method: 'POST', url: `/api/kept-files/${id}/told`, headers: { cookie: other } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: `/api/kept-files/${id}/told`, headers: { cookie } })).json()).toEqual({ ok: true });
    expect(((await app.inject({ method: 'GET', url: '/api/kept-files', headers: { cookie } })).json().files as Array<{ id: string; untold: unknown }>).find(f => f.id === id)!.untold).toBeNull();
    await app.inject({ method: 'DELETE', url: `/api/kept-files/${id}`, headers: { cookie } });
  });
});
