import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getAccountsStore } from 'spine-core/store/index.js';
import { resetMailer, type Mailer, type MailMessage } from '../mail/index.js';
import { buildTestApp, loginAs } from './helpers/app.js';
import { createTestUser, giveJob } from './helpers/seed.js';

/**
 * Jobs on the operator's side (SECURITY.md M-57): given person by person by the administrator, held only with two-step sign-in on (D17), each job
 * opening its own pages and no other, every change logged and mailed.
 */
const ADMIN = 'admin-staff@example.com';
const ADMIN_WITHOUT_ACCOUNT = 'second-admin-staff@example.com';
describe('jobs on the operator’s side', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  let sent: MailMessage[] = [];
  const mailer: Mailer = { get enabled() { return true; }, async send(m) { sent.push(m); } };
  const store = () => getAccountsStore();
  let admin: string;
  beforeAll(async () => {
    app = await buildTestApp({ accounts: { registration: 'approval' }, admin: { admins: () => new Set([ADMIN, ADMIN_WITHOUT_ACCOUNT]) } });
    await createTestUser(ADMIN);
    admin = await loginAs(app, ADMIN);
  });
  afterAll(async () => { resetMailer(null); await app.close(); });
  beforeEach(() => { sent = []; resetMailer(mailer); });
  const get = (url: string, cookie: string) => app.inject({ method: 'GET', url, headers: { cookie } });
  const send = (method: 'POST' | 'PUT', url: string, cookie: string, payload: unknown) => app.inject({ method, url, headers: { cookie }, payload: payload as Record<string, unknown> });

  it('gives a job only to an account with two-step sign-in on, and the job holds only while it is on', async () => {
    const dan = await createTestUser('dan-staff@example.com');
    const asDan = await loginAs(app, dan.email);
    const refused = await send('POST', '/api/admin/people', admin, { email: dan.email, support: true, billing: 'off', marketing: 'off' });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().code).toBe('needs_second_factor');
    await giveJob(dan.email, {}, true); // two-step sign-in on, no job yet
    const given = await send('POST', '/api/admin/people', admin, { email: dan.email, support: true, billing: 'off', marketing: 'off' });
    expect(given.statusCode).toBe(200);
    expect(given.json().person).toMatchObject({ email: dan.email, support: true, two_step: true });
    expect((await get('/api/admin/accounts', asDan)).statusCode).toBe(200);
    // Two-step sign-in turned off: the job waits, from the next request.
    await store().users.setEmailSecondFactor(dan.id, false);
    expect((await get('/api/admin/accounts', asDan)).statusCode).toBe(403);
    expect((await get('/api/admin/role', asDan)).json()).toMatchObject({ role: null, jobs: { waitsForSecondFactor: true } });
    // The person was told, in a mail that names the job and nothing else.
    expect(sent.find(m => m.to === dan.email)?.subject).toBe('Your jobs at Spine have changed');
  });

  it('opens each job’s pages to that job alone: support, billing to look or change, marketing; the service is the administrator’s', async () => {
    const people = { support: 'sup-staff@example.com', look: 'acc-staff@example.com', change: 'bil-staff@example.com', marketing: 'mkt-staff@example.com', none: 'none-staff@example.com' };
    const cookies: Record<string, string> = {};
    for (const [k, email] of Object.entries(people)) { await createTestUser(email); cookies[k] = await loginAs(app, email); }
    await giveJob(people.support, { support: true });
    await giveJob(people.look, { billing: 'look' });
    await giveJob(people.change, { billing: 'change' });
    await giveJob(people.marketing, { marketing: 'look' });
    await giveJob(people.none, {});
    const table: Array<[string, 'GET' | 'POST', string, Record<string, number>]> = [
      ['support', 'GET', '/api/admin/accounts', { support: 200, look: 403, change: 403, marketing: 403, none: 403 }],
      ['billing', 'GET', '/api/admin/withdrawals', { support: 403, look: 200, change: 200, marketing: 403, none: 403 }],
      ['billing', 'GET', '/api/admin/invoices', { support: 403, look: 200, change: 200, marketing: 403, none: 403 }],
      ['billing', 'POST', '/api/admin/invoices', { support: 403, look: 403, change: 400, marketing: 403, none: 403 }],
      ['marketing', 'GET', '/api/admin/dashboard', { support: 403, look: 403, change: 403, marketing: 200, none: 403 }],
      ['marketing', 'GET', '/api/admin/settings', { support: 403, look: 403, change: 403, marketing: 200, none: 403 }],
      ['service', 'GET', '/api/admin/fair-use', { support: 403, look: 403, change: 403, marketing: 403, none: 403 }],
      ['service', 'GET', '/api/admin/people', { support: 403, look: 403, change: 403, marketing: 403, none: 403 }],
      ['service', 'GET', '/api/admin/ai', { support: 403, look: 403, change: 403, marketing: 403, none: 403 }],
    ];
    for (const [, method, url, expected] of table) {
      for (const [who, status] of Object.entries(expected)) {
        const res = method === 'GET' ? await get(url, cookies[who]!) : await send('POST', url, cookies[who]!, {});
        expect(`${who} ${method} ${url} ${res.statusCode}`).toBe(`${who} ${method} ${url} ${status}`);
      }
    }
    // The settings: marketing reads its own (the targets) and not the AI's.
    const settings = (await get('/api/admin/settings', cookies.marketing!)).json().settings as Array<{ key: string; can_edit: boolean }>;
    expect(settings.map(s => s.key).every(k => k.startsWith('target.') || k.startsWith('mail.'))).toBe(true);
    expect(settings.every(s => !s.can_edit)).toBe(true);
    // One account's page: support and billing, never marketing; support is not told who bills it.
    const target = await createTestUser('maria-staff@example.com');
    expect((await get(`/api/admin/accounts/${target.id}/view`, cookies.marketing!)).statusCode).toBe(403);
    const seen = (await get(`/api/admin/accounts/${target.id}/view`, cookies.support!)).json().account;
    expect(seen).toMatchObject({ email: target.email, this_month: { pages: 0, questions: 0 } });
    expect(JSON.stringify(seen)).not.toMatch(/document|record|profile/);
    expect((await send('POST', '/api/admin/accounts/find', cookies.look!, { q: 'maria-staff' })).json().accounts.map((a: { email: string }) => a.email)).toEqual([target.email]);
  });

  it('lets support approve only an address its owner confirmed, and never an administrator’s (S-138)', async () => {
    const support = await createTestUser('approver-staff@example.com');
    const cookie = await loginAs(app, support.email);
    await giveJob(support.email, { support: true });
    const ask = async (email: string) => {
      expect((await app.inject({ method: 'POST', url: '/api/auth/register', payload: { email, password: 'a-brand-new-password', consent_health_data: true, accept_terms: true } })).statusCode).toBe(200);
      return (await store().users.findByEmail(email))!.id;
    };
    const approve = async (id: string, as: string) => (await send('POST', `/api/admin/accounts/${id}/approve`, as, {})).statusCode;
    const id = await ask('asks-staff@example.com');
    expect(await approve(id, cookie)).toBe(409);
    expect(await store().users.findById(id)).toMatchObject({ approved: 0, email_verified_at: null });
    await store().users.markVerified(id, new Date().toISOString());
    expect(await approve(id, cookie)).toBe(200);
    // An administrator's address with no account yet: whoever asks for one at it does not become the administrator by support's approval, confirmed or not.
    const boss = await ask(ADMIN_WITHOUT_ACCOUNT);
    expect(await approve(boss, cookie)).toBe(403);
    await store().users.markVerified(boss, new Date().toISOString());
    expect(await approve(boss, cookie)).toBe(403);
    expect(await approve(boss, admin)).toBe(200);
  });

  it('logs every job given, changed and taken, and the administrator alone reads the log', async () => {
    const ioana = await createTestUser('ioana-staff@example.com');
    await giveJob(ioana.email, {});
    await send('POST', '/api/admin/people', admin, { email: ioana.email, support: false, billing: 'look', marketing: 'change' });
    await send('PUT', `/api/admin/people/${ioana.id}`, admin, { support: false, billing: 'off', marketing: 'off' });
    const lines = (await get('/api/admin/log', admin)).json().lines as Array<{ kind: string; actor: string; subject: string }>;
    expect(lines.slice(0, 2).map(l => [l.kind, l.subject])).toEqual([['job_taken', ioana.email], ['job_given', ioana.email]]);
    expect(lines[0]!.actor).toBe(ADMIN);
    expect(sent.at(-1)?.subject).toBe('You no longer hold a job at Spine');
    expect(await store().staff.get(ioana.id)).toBeNull();
  });

  it('keeps each person’s notice hours, within bounds', async () => {
    const elena = await createTestUser('elena-staff@example.com');
    const cookie = await loginAs(app, elena.email);
    await giveJob(elena.email, { support: true });
    expect((await send('PUT', '/api/admin/notices', cookie, { days: '1111100', from: 1080, to: 480, mode: 'each' })).statusCode).toBe(400);
    expect((await send('PUT', '/api/admin/notices', cookie, { days: '1111100', from: 480, to: 1140, mode: 'hourly', languages: ['ro', 'fr', 'not a language'] })).statusCode).toBe(200);
    expect((await get('/api/admin/notices', cookie)).json().notices).toEqual({ days: '1111100', from: 480, to: 1140, mode: 'hourly', languages: ['ro', 'fr'] });
    // Someone with no job has no notices to set.
    const plain = await createTestUser('plain-staff@example.com');
    expect((await get('/api/admin/notices', await loginAs(app, plain.email))).statusCode).toBe(403);
  });
});
