import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { randomBytes } from 'crypto';
import { buildTestApp, loginAs, loginSession } from './helpers/app.js';
import { createTestUser } from './helpers/seed.js';
import { receiptMessage, type Receipt } from 'spine-core/relay/receipt.js';
import { newReceiptKey, receiptSigner, type ReceiptSigner } from '../relay/receipt-key.js';

/**
 * The server's part of a reader's kept translations (SECURITY.md M-56, T-71): it takes a sealed call only with the value only the link's key makes,
 * for a live link that is not a card, with a receipt the relay signed lately for this link's pass, once a receipt, and gives it back for its lookup;
 * the owner's device collects what it has not seen, for its own links only. The server never sees the text: the page checks the rest.
 */
const id = () => randomBytes(16).toString('base64url');
const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
const CHECK = 'c'.repeat(43);
const lookup = () => randomBytes(32).toString('base64url');
const sealed = randomBytes(300).toString('base64url');

describe('a reader’s kept translations at the server', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  let owner: string;
  let other: string;
  let signer: ReceiptSigner;
  const dir = mkdtempSync(path.join(tmpdir(), 'spine-kept-'));
  const saved = { ...process.env };

  beforeAll(async () => {
    process.env.DATA_DIR = dir;
    const key = newReceiptKey();
    signer = await receiptSigner(key.seed);
    process.env.SPINE_RECEIPT_KEYS = key.publicKey;
    app = await buildTestApp();
    owner = await loginSession(app);
    await createTestUser('kept-other@spine.test');
    other = await loginAs(app, 'kept-other@spine.test');
  });
  afterAll(() => { process.env = saved; rmSync(dir, { recursive: true, force: true }); });

  const publish = async (cookie = owner, headers: Record<string, string> = {}) => {
    const share = id();
    const res = await app.inject({ method: 'PUT', url: `/api/shared/${share}`, headers: { cookie, 'content-type': 'application/octet-stream', 'x-spine-pass-check': CHECK, 'x-spine-expires': inHours(24), ...headers }, payload: randomBytes(100) });
    expect(res.statusCode).toBe(201);
    return share;
  };
  const receipt = (over: Partial<Receipt> = {}, by: ReceiptSigner = signer): Receipt => {
    const signed = { v: 1 as const, key: by.keyId, task: 'translation' as const, model: 'm', answered: 'm', subject: 'share:x', at: Date.now(), request: 'a'.repeat(64), result: 'b'.repeat(64), ...over };
    return { ...signed, sig: by.sign(receiptMessage(signed)) };
  };
  const keep = (share: string, body: Record<string, unknown>) => app.inject({ method: 'POST', url: `/api/shared/${share}/translations`, payload: { check: CHECK, lookup: body.lookup ?? lookup(), sealed, ...body } });
  const read = (share: string, at: string, check = CHECK) => app.inject({ method: 'GET', url: `/api/shared/${share}/translations?lookup=${at}`, headers: { 'x-spine-check': check } });

  it('keeps a call with the relay’s receipt for this link, once, and gives it back for its lookup only', async () => {
    const share = await publish();
    const at = lookup();
    const r = receipt({ subject: `share:${share}` });
    expect((await keep(share, { lookup: at, receipt: r })).statusCode).toBe(201);
    expect((await keep(share, { lookup: at, receipt: r })).statusCode).toBe(200); // the same receipt again is not a second
    expect((await read(share, at)).json()).toEqual({ calls: [{ receipt: r, sealed }] });
    expect((await read(share, lookup())).json()).toEqual({ calls: [] });
    expect((await read(share, at, 'd'.repeat(43))).statusCode).toBe(403);
  });

  it('refuses one without the key’s value, with a receipt for another link, from another key, changed, stale, or not a translation', async () => {
    const share = await publish();
    const mine = { subject: `share:${share}` };
    expect((await keep(share, { check: 'd'.repeat(43), receipt: receipt(mine) })).statusCode).toBe(403);
    expect((await keep(share, { receipt: receipt({ subject: 'share:another' }) })).json()).toMatchObject({ code: 'receipt_refused' });
    expect((await keep(share, { receipt: receipt(mine, await receiptSigner(newReceiptKey().seed)) })).statusCode).toBe(422);
    expect((await keep(share, { receipt: { ...receipt(mine), result: 'c'.repeat(64) } })).statusCode).toBe(422);
    expect((await keep(share, { receipt: receipt({ ...mine, at: Date.now() - 2 * 3_600_000 }) })).statusCode).toBe(422);
    expect((await keep(share, { receipt: { ...receipt(mine), task: 'chat' } })).statusCode).toBe(422);
    expect((await keep(share, { receipt: receipt(mine), sealed: 'x' })).statusCode).toBe(400);
    expect((await keep(share, { receipt: receipt(mine), lookup: 'short' })).statusCode).toBe(400);
  });

  it('keeps nothing for a card, or a link that ended', async () => {
    const card = await publish(owner, { 'x-spine-kind': 'card' });
    expect((await keep(card, { receipt: receipt({ subject: `share:${card}` }) })).statusCode).toBe(404);
    const share = await publish();
    await app.inject({ method: 'DELETE', url: `/api/shared/${share}`, headers: { cookie: owner } });
    expect((await keep(share, { receipt: receipt({ subject: `share:${share}` }) })).statusCode).toBe(410);
  });

  it('gives the owner’s device what it has not collected, of its own links only, once', async () => {
    const share = await publish();
    const theirs = await publish(other);
    const at = lookup();
    await keep(share, { lookup: at, receipt: receipt({ subject: `share:${share}` }) });
    await keep(theirs, { receipt: receipt({ subject: `share:${theirs}` }) });
    const inbox = (cookie: string) => app.inject({ method: 'GET', url: `/api/shared/translations/inbox?links=${share},${theirs}`, headers: { cookie } });
    const { calls } = (await inbox(owner)).json() as { calls: Array<{ link: string; name: string; kept: { sealed: string } }> };
    expect(calls.map(c => [c.link, c.name.split('.')[0], c.kept.sealed])).toEqual([[share, at, sealed]]);
    expect((await app.inject({ method: 'POST', url: '/api/shared/translations/inbox/ack', headers: { cookie: other }, payload: { taken: calls.map(c => ({ link: c.link, name: c.name })) } })).statusCode).toBe(200);
    expect((await inbox(owner)).json().calls).toHaveLength(1); // another account's ack removes nothing of the owner's
    await app.inject({ method: 'POST', url: '/api/shared/translations/inbox/ack', headers: { cookie: owner }, payload: { taken: calls.map(c => ({ link: c.link, name: c.name })) } });
    expect((await inbox(owner)).json().calls).toEqual([]);
    expect((await read(share, at)).json().calls).toHaveLength(1); // still there for the next reader
    expect((await app.inject({ method: 'GET', url: `/api/shared/translations/inbox?links=${share}` })).statusCode).toBe(401);
  });
});
