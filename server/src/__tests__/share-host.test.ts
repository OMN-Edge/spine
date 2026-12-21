import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { buildTestApp, loginSession, testShareHost } from './helpers/app.js';
import { OWNER_ID, seedDocument } from './helpers/seed.js';
import { getStore } from 'spine-core/store/index.js';
import { useShareHost, type ShareHost, type PublishInput } from 'spine-core/share-host.js';

/**
 * The share routes with a device behind them: what they ask it to do, in what order, and what they say when it fails. The device's own
 * work (making the copy, sealing it, wrapping a key) is tested where it lives.
 */
describe('share links made by a device', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  let cookie: string;
  let doc: string;
  let page: string;
  let leftOut: string[] | undefined;
  const calls: string[] = [];
  let published: PublishInput[] = [];
  let failWith: (Error & { status?: number }) | null = null;
  let keyCounter = 0;

  const host: ShareHost = {
    async publish(input) { if (failWith) throw failWith; published.push(input); calls.push(`publish${input.newKey ? ':new-key' : ''}`); return { key: `key-${++keyCounter}`, published: true, digest: leftOut ? '' : `digest-${keyCounter}`, leftOut }; },
    async update(l) { calls.push(`update:${l.requireApproval}`); },
    async revoke(id) { if (failWith) throw failWith; calls.push(`revoke:${id.length > 0}`); },
    async pull() { calls.push('pull'); },
    async answer(_u, r, decision, shareKey) { if (failWith) throw failWith; calls.push(`answer:${decision}:${r.visitorKey}:${shareKey}`); },
    async publishCard({ id, key }) { return { id: id ?? 'card-id', key: key ?? 'card-key' }; },
    async reviewCard() { return undefined; },
    async takeCard() { return undefined; },
    async revokeCard() { return undefined; },
    mailsOwner: () => true,
    addressOf: (id, key) => `https://spine.test/share/${id}${key ? `#${key}` : ''}`,
  };

  beforeAll(async () => {
    app = await buildTestApp();
    cookie = await loginSession(app);
    ({ id: doc, pageId: page } = (await seedDocument({})) as { id: string; pageId: string });
    useShareHost(host);
  });
  afterAll(() => useShareHost(testShareHost));
  beforeEach(() => { calls.length = 0; published = []; failWith = null; leftOut = undefined; });

  const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) => app.inject({ method, url, headers: { cookie }, payload: payload as object | undefined });
  const create = (extra: Record<string, unknown> = {}) => call('POST', '/api/share-links', { scope: 'document_ids', scope_value: [doc], ...extra });

  it('refuses every owner share route in a process that has no share host, and creates nothing', async () => {
    useShareHost(null);
    try {
      expect((await create()).statusCode).toBe(503);
      expect((await create()).json()).toMatchObject({ code: 'no_share_host' });
      expect((await call('GET', '/api/share-links')).statusCode).toBe(503);
      expect((await call('DELETE', '/api/share-links/some-id')).statusCode).toBe(503);
    } finally {
      useShareHost(host);
    }
    expect((await call('GET', '/api/share-links')).json()).toEqual([]);
  });

  it('has the device seal and send the copy, keeps the key in the owner’s records, and gives an address with the key after the #', async () => {
    const res = await create();
    expect(res.statusCode).toBe(201);
    const body = res.json<{ id: string; url: string }>();
    expect(body.url).toBe(`https://spine.test/share/${body.id}#key-${keyCounter}`);
    expect(published).toHaveLength(1);
    expect(published[0]).toMatchObject({ userId: OWNER_ID, documentIds: [doc], newKey: true });
    expect(await getStore().shareLinks.keyFor(OWNER_ID, body.id)).toBe(`key-${keyCounter}`);
  });

  it('gives an address with no key for a link that needs approval, and says whether the owner will be mailed', async () => {
    const res = await create({ require_approval: true });
    const body = res.json<{ id: string; url: string; approval_mail: boolean }>();
    expect(body.url).toBe(`https://spine.test/share/${body.id}`);
    expect(body.approval_mail).toBe(true);
  });

  it('does not leave a link behind that could not be published', async () => {
    failWith = Object.assign(new Error('the shares hold too much; revoke one first'), { status: 413, code: 'full' });
    const res = await create({ label: 'will fail' });
    expect(res.statusCode).toBe(413);
    expect(res.json().code).toBe('full');
    const links = (await call('GET', '/api/share-links')).json<Array<{ label: string | null; revoked: boolean }>>();
    expect(links.find(l => l.label === 'will fail')?.revoked).toBeTruthy();
  });

  it('collects what visitors did before showing the list, a link, or the requests', async () => {
    const { id } = (await create()).json<{ id: string }>();
    calls.length = 0;
    await call('GET', '/api/share-links');
    await call('GET', `/api/share-links/${id}`);
    await call('GET', '/api/share-requests');
    expect(calls.filter(c => c === 'pull')).toHaveLength(3);
  });

  it('makes the copy again when what it holds changes, under a new key only when the approval setting does', async () => {
    const { id } = (await create({ label: 'first' })).json<{ id: string }>();
    calls.length = 0;
    const relabel = await call('PATCH', `/api/share-links/${id}`, { label: 'second', allow_chat: true });
    expect(calls).toEqual(['publish']);
    expect(relabel.json().url).toContain('#key-');

    calls.length = 0;
    const approval = await call('PATCH', `/api/share-links/${id}`, { require_approval: true });
    expect(calls).toEqual(['publish:new-key']);
    expect(approval.json().url).toBe(`https://spine.test/share/${id}`);

    calls.length = 0;
    await call('PATCH', `/api/share-links/${id}`, { expires_days: 3 });
    expect(calls).toEqual(['update:true']);
  });

  it('looks at every live link again when asked, makes the copy again for the ones the host says changed, and skips revoked and ended links', async () => {
    const live = (await create({ label: 'live' })).json<{ id: string }>();
    const revoked = (await create({ label: 'revoked' })).json<{ id: string }>();
    await call('DELETE', `/api/share-links/${revoked.id}`);
    published = [];
    const res = await call('POST', '/api/share-links/refresh');
    expect(res.statusCode).toBe(200);
    const seen = published.map(p => p.link.id);
    expect(seen).toContain(live.id);
    expect(seen).not.toContain(revoked.id);
    expect(published.every(p => p.unlessUnchanged === true && p.newKey === false)).toBe(true);
    expect(await getStore().shareLinks.copyDigest(OWNER_ID, live.id)).toMatch(/^digest-/);
  });

  it('makes no copy for a link whose stored scope cannot be trusted, and ends the copy there is', async () => {
    // As two devices that changed one link could leave it: everything, with a leftover list. Read as it stands it would share the whole archive.
    const { id } = (await create()).json<{ id: string }>();
    expect(await getStore().shareLinks.update(OWNER_ID, id, { scope: 'all', scopeValue: JSON.stringify([doc]) }, new Date().toISOString())).toBe('ok');
    expect(await getStore().shareLinks.findFor(OWNER_ID, id)).toMatchObject({ scope: 'all', scope_value: JSON.stringify([doc]) });
    published = []; calls.length = 0;
    expect((await call('POST', '/api/share-links/refresh')).statusCode).toBe(200);
    expect(published.map(p => p.link.id)).not.toContain(id);
    expect(calls).toContain('revoke:true');
    expect(!!(await getStore().shareLinks.findFor(OWNER_ID, id))!.revoked).toBe(true);
  });

  it('revokes at the server too, and says so when the server could not be told', async () => {
    const { id } = (await create()).json<{ id: string }>();
    calls.length = 0;
    expect((await call('DELETE', `/api/share-links/${id}`)).statusCode).toBe(200);
    expect(calls).toEqual(['revoke:true']);

    // Not told: the link is not shown as ended, and ending it again tells the server again (SECURITY.md S-83).
    const other = (await create()).json<{ id: string }>();
    failWith = new Error('offline');
    expect((await call('DELETE', `/api/share-links/${other.id}`)).statusCode).toBe(502);
    expect((await getStore().shareLinks.findFor(OWNER_ID, other.id))!.revoked).toBe(false);
    failWith = null; calls.length = 0;
    expect((await call('DELETE', `/api/share-links/${other.id}`)).statusCode).toBe(200);
    expect(calls).toEqual(['revoke:true']);
    expect((await getStore().shareLinks.findFor(OWNER_ID, other.id))!.revoked).toBe(true);
    // One shown as ended that the server was never told of, from before: ended there when the app opens.
    calls.length = 0;
    await call('POST', '/api/share-links/prepare');
    expect(calls).toContain('revoke:true');
  });

  it('does not show approval as on until the server has taken it, and saving it again sends it under a new key (S-83)', async () => {
    const { id } = (await create()).json<{ id: string }>();
    failWith = new Error('offline');
    expect((await call('PATCH', `/api/share-links/${id}`, { require_approval: true })).statusCode).toBe(502);
    expect((await getStore().shareLinks.findFor(OWNER_ID, id))!.require_approval).toBe(false);
    failWith = null; calls.length = 0;
    expect((await call('PATCH', `/api/share-links/${id}`, { require_approval: true })).statusCode).toBe(200);
    expect(calls).toEqual(['publish:new-key']);
    expect(published.at(-1)!.link.require_approval).toBe(true);
    expect((await getStore().shareLinks.findFor(OWNER_ID, id))!.require_approval).toBe(true);
  });

  it('sends one copy of a link at a time, so a refresh that began before approval was turned on does not end after it (S-96)', async () => {
    const { id } = (await create()).json<{ id: string }>();
    const sent: boolean[] = [];
    let release = () => undefined as void;
    let begun = () => undefined as void;
    const started = new Promise<void>(r => { begun = r; });
    useShareHost({ ...host, async publish(input) {
      if (input.link.id === id && input.unlessUnchanged) { begun(); await new Promise<void>(r => { release = r; }); }
      if (input.link.id === id) sent.push(input.link.require_approval);
      return host.publish(input);
    } });
    try {
      const refresh = call('POST', '/api/share-links/refresh');
      await started;
      const change = call('PATCH', `/api/share-links/${id}`, { require_approval: true });
      await new Promise(r => setTimeout(r, 30));
      release();
      await Promise.all([refresh, change]);
      expect(sent).toEqual([false, true]);
    } finally { useShareHost(host); }
  });

  it('withdraws access with a new key, which the others let in are given and the one put out is not (S-92)', async () => {
    const { id } = (await create({ require_approval: true })).json<{ id: string }>();
    for (const v of ['out', 'stays']) {
      await getStore().shareLinks.createRequest(id, { id: `req-${v}`, visitorHash: `key-of-${v}`, note: null, ipAddress: null, userAgent: null, requestedAt: new Date().toISOString() }, 5);
      await call('POST', `/api/share-requests/req-${v}/decision`, { decision: 'approve' });
    }
    calls.length = 0;
    expect((await call('POST', '/api/share-requests/req-out/decision', { decision: 'deny' })).statusCode).toBe(200);
    expect(calls.filter(c => c !== 'pull')).toEqual(['publish:new-key', `answer:approve:key-of-stays:key-${keyCounter}`, 'answer:deny:key-of-out:null']);
    expect(await getStore().shareLinks.keyFor(OWNER_ID, id)).toBe(`key-${keyCounter}`);
  });

  it('sends nothing new under a key someone whose access ended may hold, until the owner changes the link, which makes a new one (S-88)', async () => {
    let mark = 'before';
    useShareHost({ ...host, recordsMark: async () => mark });
    try {
      const { id } = (await create()).json<{ id: string }>();
      const refreshed = async () => { published = []; await call('POST', '/api/share-links/refresh'); return published.some(p => p.link.id === id); };
      expect(await refreshed()).toBe(true);
      mark = 'after'; // access ended, so the records have a new key
      expect(await refreshed()).toBe(false);
      calls.length = 0;
      const change = await call('PATCH', `/api/share-links/${id}`, { expires_days: 3 });
      expect(calls).toEqual(['publish:new-key']);
      expect(change.json().url).toContain(`#key-${keyCounter}`);
      expect(await refreshed()).toBe(true);
    } finally { useShareHost(host); }
  });

  it('goes on sending a link from before the marks were kept where nobody was ever let in, at the address it has (S-88)', async () => {
    const { id } = (await create()).json<{ id: string }>(); // made with no mark
    const key = await getStore().shareLinks.keyFor(OWNER_ID, id);
    let never = false;
    let mark = 'now';
    useShareHost({ ...host, recordsMark: async () => mark, neverLetIn: async () => never });
    try {
      const refreshed = async () => { published = []; await call('POST', '/api/share-links/refresh'); return published.some(p => p.link.id === id); };
      expect(await refreshed()).toBe(false); // someone was let in: they may have its key
      never = true;
      expect(await refreshed()).toBe(true);
      calls.length = 0;
      await call('PATCH', `/api/share-links/${id}`, { expires_days: 3 });
      expect(calls).toEqual(['update:false']);
      expect(await getStore().shareLinks.keyFor(OWNER_ID, id)).toBe(key);
      mark = 'after'; // the mark it took counts from then on
      expect(await refreshed()).toBe(false);
    } finally { useShareHost(host); }
  });

  it('makes another key at the next change of a link whose new key was lost after the server took the copy, and only then (S-96)', async () => {
    useShareHost({ ...host, recordsMark: async () => 'mark', neverLetIn: async () => true });
    try {
      const relabelled = async (arrived: boolean) => {
        const { id } = (await create()).json<{ id: string }>();
        failWith = Object.assign(new Error('lost'), { arrived });
        expect((await call('PATCH', `/api/share-links/${id}`, { require_approval: true })).statusCode).toBe(502);
        failWith = null;
        calls.length = 0;
        await call('PATCH', `/api/share-links/${id}`, { label: 'another name' });
        return calls;
      };
      expect(await relabelled(true)).toEqual(['publish:new-key']);
      expect(await relabelled(false)).toEqual(['publish']);
    } finally { useShareHost(host); }
  });

  it('answers a visitor’s request through the device, with the share key only for an approval', async () => {
    const { id } = (await create({ require_approval: true })).json<{ id: string }>();
    await getStore().shareLinks.createRequest(id, { id: 'req-1', visitorHash: 'visitor-public-key', note: 'Dr. Example', ipAddress: 'NL', userAgent: null, requestedAt: new Date().toISOString() }, 5);
    calls.length = 0;
    const res = await call('POST', '/api/share-requests/req-1/decision', { decision: 'approve' });
    expect(res.statusCode).toBe(200);
    expect(calls).toContain(`answer:approve:visitor-public-key:key-${keyCounter}`);
    expect((await call('GET', '/api/share-requests/req-1')).json().status).toBe('approved');

    await getStore().shareLinks.createRequest(id, { id: 'req-2', visitorHash: 'another-key', note: null, ipAddress: null, userAgent: null, requestedAt: new Date().toISOString() }, 5);
    calls.length = 0;
    await call('POST', '/api/share-requests/req-2/decision', { decision: 'deny' });
    expect(calls).toContain('answer:deny:another-key:null');
  });

  // SECURITY.md S-40: the owner's side shows the code the visitor's page shows, made from the key the request carries.
  it('shows each request with the code its key makes, for the owner to compare with the visitor’s', async () => {
    const { id } = (await create({ require_approval: true })).json<{ id: string }>();
    await getStore().shareLinks.createRequest(id, { id: 'req-code', visitorHash: 'visitor-public-key-for-code', note: null, ipAddress: null, userAgent: null, requestedAt: new Date().toISOString() }, 5);
    const { visitorCode } = await import('spine-core/share-code.js');
    const expected = await visitorCode('visitor-public-key-for-code');
    expect((await call('GET', '/api/share-requests/req-code')).json().code).toBe(expected);
    expect((await call('GET', '/api/share-requests')).json<Array<{ id: string; code: string }>>().find(r => r.id === 'req-code')?.code).toBe(expected);
    // The link's own page approves too (S-82).
    expect((await call('GET', `/api/share-links/${id}`)).json<{ requests: Array<{ code: string }> }>().requests[0]!.code).toBe(expected);
  });

  it('leaves a request unanswered here when the answer could not be sent', async () => {
    const { id } = (await create({ require_approval: true })).json<{ id: string }>();
    await getStore().shareLinks.createRequest(id, { id: 'req-3', visitorHash: 'k3', note: null, ipAddress: null, userAgent: null, requestedAt: new Date().toISOString() }, 5);
    failWith = new Error('offline');
    expect((await call('POST', '/api/share-requests/req-3/decision', { decision: 'approve' })).statusCode).toBe(502);
    expect((await call('GET', '/api/share-requests/req-3')).json().status).toBe('pending');
  });

  it('says which documents went without the picture of a page the device could not read, and makes the link', async () => {
    leftOut = [page];
    const res = await create({ include_scans: true });
    expect(res.statusCode).toBe(201);
    expect(res.json().left_out).toEqual([{ document_id: doc, title: null, pages: [1] }]);
    leftOut = undefined;
    expect((await create()).json().left_out).toEqual([]);
  });

  it('tells a link that failed for want of the server from one that failed on the device', async () => {
    failWith = new TypeError('Failed to fetch');
    expect((await create()).json()).toMatchObject({ code: 'unreachable' });
    // Safari's synchronous read of a page's file, cut when a phone that slept wakes: a DOMException named NetworkError, not a TypeError.
    failWith = Object.assign(new Error('A network error occurred.'), { name: 'NetworkError' });
    expect((await create()).json()).toMatchObject({ code: 'unreachable' });
    failWith = Object.assign(new Error('could not open: wrong key, wrong place or changed bytes'), { name: 'OpenError' });
    const res = await create();
    expect(res.statusCode).toBe(502);
    expect(res.json().code).toBeUndefined();
  });
});

