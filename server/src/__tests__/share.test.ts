import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { buildTestApp, loginSession } from './helpers/app.js';
import { createTestUser, seedDocument, seedShareLink, OWNER_ID, TEST_PASSWORD } from './helpers/seed.js';
import { getStore } from 'spine-core/store/index.js';

let app: Awaited<ReturnType<typeof buildTestApp>>;
let cookie: string;

beforeAll(async () => {
  app = await buildTestApp();
  cookie = await loginSession(app);
  // A link over nothing is refused (T-62): the owner has one document, tagged.
  await seedDocument({ tags: ['cardiology'] });
});
afterAll(async () => { await app.close(); });

describe('POST /api/share-links', () => {
  it('creates a link with scope=all', async () => {
    const res = await app.inject({
      method: 'POST', url: '/api/share-links',
      headers: { cookie },
      payload: { label: 'Dr. Test', scope: 'all', expires_days: 7 },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.id).toBeDefined();
    expect(body.url).toContain('/share/');
    expect(body.expires_at).toBeDefined();
  });

  it('creates a link scoped to a tag', async () => {
    const res = await app.inject({
      method: 'POST', url: '/api/share-links',
      headers: { cookie },
      payload: { scope: 'tag', scope_value: 'cardiology', expires_days: 3 },
    });
    expect(res.statusCode).toBe(201);
  });

  it('refuses a link over nothing: an empty archive, or a tag no document carries (T-62)', async () => {
    const empty = await createTestUser('nothing-to-share@spine.test');
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: empty.email, password: TEST_PASSWORD } });
    const theirs = login.cookies.map(c => `${c.name}=${c.value}`).join('; ');
    const all = await app.inject({ method: 'POST', url: '/api/share-links', headers: { cookie: theirs }, payload: { scope: 'all' } });
    expect(all.statusCode).toBe(400);
    expect(all.json().code).toBe('nothing_to_share');
    const none = await app.inject({ method: 'POST', url: '/api/share-links', headers: { cookie }, payload: { scope: 'tag', scope_value: 'a tag nobody has' } });
    expect(none.json().code).toBe('nothing_to_share');
    expect((await getStore().shareLinks.listFor(empty.id))).toEqual([]);
  });

  it('rejects expires_days over 30', async () => {
    const res = await app.inject({
      method: 'POST', url: '/api/share-links',
      headers: { cookie },
      payload: { scope: 'all', expires_days: 31 },
    });
    expect(res.statusCode).toBe(400);
  });

  it('lives for the hours asked, from one hour to thirty days', async () => {
    const make = (payload: object) => app.inject({ method: 'POST', url: '/api/share-links', headers: { cookie }, payload: { scope: 'all', ...payload } });
    const hour = await make({ expires_hours: 1 });
    expect(hour.statusCode).toBe(201);
    const ms = new Date(hour.json().expires_at).getTime() - Date.now();
    expect(ms).toBeGreaterThan(59 * 60_000);
    expect(ms).toBeLessThanOrEqual(60 * 60_000);
    expect((await make({ expires_hours: 720 })).statusCode).toBe(201);
    for (const bad of [0, 721, 1.5, '3']) expect((await make({ expires_hours: bad })).statusCode).toBe(400);
    expect((await make({ expires_hours: 2, expires_days: 2 })).statusCode).toBe(400);
  });

  it('opens from the time asked, before its end, and keeps that time with the link', async () => {
    const make = (payload: object) => app.inject({ method: 'POST', url: '/api/share-links', headers: { cookie }, payload: { scope: 'all', expires_hours: 24, ...payload } });
    const opens = new Date(Date.now() + 20 * 3_600_000).toISOString();
    const made = await make({ opens_at: opens });
    expect(made.statusCode).toBe(201);
    const listed = (await app.inject({ method: 'GET', url: '/api/share-links', headers: { cookie } })).json() as Array<{ id: string; opens_at: string | null }>;
    expect(listed.find(l => l.id === made.json().id)?.opens_at).toBe(opens);
    for (const bad of [new Date(Date.now() + 25 * 3_600_000).toISOString(), 'tomorrow', 12]) expect((await make({ opens_at: bad })).statusCode).toBe(400);
    // An exact end, for a link that must end when the person was told.
    const until = new Date(Date.now() + 30 * 3_600_000 + 123_000).toISOString();
    const exact = await app.inject({ method: 'POST', url: '/api/share-links', headers: { cookie }, payload: { scope: 'all', expires_at: until, opens_at: opens } });
    expect(exact.json().expires_at).toBe(until);
    expect((await app.inject({ method: 'POST', url: '/api/share-links', headers: { cookie }, payload: { scope: 'all', expires_at: until, expires_hours: 2 } })).statusCode).toBe(400);
    // It cannot be made to end before it opens: it would never open.
    const shortened = await app.inject({ method: 'PATCH', url: `/api/share-links/${exact.json().id}`, headers: { cookie }, payload: { expires_hours: 2 } });
    expect(shortened.json().code).toBe('ends_before_it_opens');
  });

  it('returns 401 without auth', async () => {
    const res = await app.inject({
      method: 'POST', url: '/api/share-links',
      payload: { scope: 'all' },
    });
    expect(res.statusCode).toBe(401);
  });
});

/**
 * P2: a link whose scope cannot be fully resolved must never be stored, because
 * the read path would have nothing to narrow by. S-1 was exactly this — a
 * `tag` scope with no scope_value was accepted, then read as the whole archive.
 */
describe('POST /api/share-links — scope validation (P2, S-1)', () => {
  const rejected: Array<[string, Record<string, unknown>]> = [
    ['tag with no scope_value', { scope: 'tag' }],
    ['tag with an empty scope_value', { scope: 'tag', scope_value: '  ' }],
    ['tag with a non-string scope_value', { scope: 'tag', scope_value: ['cardiology'] }],
    ['document_ids with no scope_value', { scope: 'document_ids' }],
    ['document_ids with an empty array', { scope: 'document_ids', scope_value: [] }],
    ['document_ids with a non-string id', { scope: 'document_ids', scope_value: [1, 2] }],
    ['date_range with no scope_value', { scope: 'date_range' }],
    ['date_range missing a bound', { scope: 'date_range', scope_value: { from: '2025-01-01' } }],
    ['date_range with a malformed date', { scope: 'date_range', scope_value: { from: '01-01-2025', to: '2025-02-01' } }],
    ['date_range with an impossible date', { scope: 'date_range', scope_value: { from: '2025-02-30', to: '2025-03-01' } }],
    ['date_range with from after to', { scope: 'date_range', scope_value: { from: '2025-05-01', to: '2025-04-01' } }],
    ['an unrecognised scope', { scope: 'everything' }],
    ['all with a scope_value', { scope: 'all', scope_value: 'cardiology' }],
  ];

  for (const [name, payload] of rejected) {
    it(`rejects ${name}`, async () => {
      const res = await app.inject({
        method: 'POST', url: '/api/share-links',
        headers: { cookie },
        payload,
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ error: expect.any(String) });
    });
  }

  it('stores no row for a rejected scope', async () => {
    const before = (await getStore().shareLinks.listFor(OWNER_ID)).length;

    await app.inject({
      method: 'POST', url: '/api/share-links',
      headers: { cookie },
      payload: { scope: 'tag' },
    });

    const after = (await getStore().shareLinks.listFor(OWNER_ID)).length;
    expect(after).toBe(before);
  });

  it('stores a tag scope the read path can resolve (S-6)', async () => {
    const create = await app.inject({
      method: 'POST', url: '/api/share-links',
      headers: { cookie },
      payload: { scope: 'tag', scope_value: 'cardiology' },
    });
    expect(create.statusCode).toBe(201);
    const { id: shareId } = create.json() as { id: string };

    // The whole of S-6: creation JSON-encoded the tag and the read path
    // compared the encoded form to tags.name, so this returned 0 of 8 matches.
    const read = await app.inject({ method: 'GET', url: `/api/share/${shareId}/documents` });
    expect(read.statusCode).toBe(200);
  });
});

describe('GET /api/share-links', () => {
  it('lists created links', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/share-links', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(Array.isArray(res.json())).toBe(true);
  });

  it('does not return the share’s key or anything token-shaped (S-8)', async () => {
    const create = await app.inject({
      method: 'POST', url: '/api/share-links',
      headers: { cookie },
      payload: { scope: 'all', expires_days: 7 },
    });
    expect(create.statusCode).toBe(201);

    const res = await app.inject({ method: 'GET', url: '/api/share-links', headers: { cookie } });
    const links = res.json() as Array<Record<string, unknown>>;
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) {
      expect(link).not.toHaveProperty('token');
      expect(link).not.toHaveProperty('key');
    }
    expect(res.body).not.toContain('test-share-key');
  });
});

describe('DELETE /api/share-links/:id', () => {
  it('revokes a link', async () => {
    const create = await app.inject({
      method: 'POST', url: '/api/share-links',
      headers: { cookie },
      payload: { scope: 'all', expires_days: 1 },
    });
    const { id } = create.json();

    const del = await app.inject({ method: 'DELETE', url: `/api/share-links/${id}`, headers: { cookie } });
    expect(del.statusCode).toBe(200);

    const list = await app.inject({ method: 'GET', url: '/api/share-links', headers: { cookie } });
    const links = list.json() as Array<{ id: string; revoked: boolean }>;
    expect(links.find(l => l.id === id)?.revoked).toBe(true);
  });
});

describe('GET /api/share/:shareId/documents', () => {
  it('returns 410 for an expired shareId', async () => {
    await seedShareLink({
      id: 'expired-shareId',
      expiresAt: '2020-01-02T00:00:00.000Z',
    });

    const res = await app.inject({ method: 'GET', url: '/api/share/expired-shareId/documents' });
    expect(res.statusCode).toBe(410);
  });

  it('returns 410 for a revoked shareId', async () => {
    await seedShareLink({ id: 'revoked-shareId', revoked: true });

    const res = await app.inject({ method: 'GET', url: '/api/share/revoked-shareId/documents' });
    expect(res.statusCode).toBe(410);
  });

  it('returns documents for a valid shareId', async () => {
    await seedShareLink({ id: 'valid-shareId' });

    const res = await app.inject({ method: 'GET', url: '/api/share/valid-shareId/documents' });
    expect(res.statusCode).toBe(200);
    expect(Array.isArray(res.json())).toBe(true);
  });
});
