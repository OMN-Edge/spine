import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getAccountsStore } from 'spine-core/store/index.js';
import { buildTestApp, loginAs } from './helpers/app.js';
import { createTestUser, giveJob, TEST_PASSWORD } from './helpers/seed.js';
import { STAND_IN, STAND_IN_ENV } from './helpers/billing.js';
import { putSubscription } from './helpers/plans.js';

/** The subscriptions on the admin page, read from Spine's own copy: an administrator's list, with where billing's dashboard is for what is done about one. */
const ADMIN = 'admin-subscriptions@spine.test';
const MARKETING = 'marketing-subscriptions@spine.test';
const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

describe('the subscriptions on the admin page', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  const store = () => getAccountsStore();
  beforeAll(async () => {
    app = await buildTestApp({ accounts: { registration: 'approval' }, admin: { admins: () => new Set([ADMIN]), secondStep: false } });
    await createTestUser(ADMIN);
    await createTestUser(MARKETING);
    await giveJob(MARKETING, { marketing: 'look' }, false);
  });
  afterAll(async () => { await app.close(); });
  const as = (email: string) => loginAs(app, email, TEST_PASSWORD);

  async function subscriber(name: string, provider: 'standin' | 'operator', status = 'active') {
    const user = await createTestUser(`${name}@spine.test`);
    await putSubscription(store(), {
      user_id: user.id, provider, interval: provider === 'standin' ? 'month' : null,
      plan: 'premium', status, founding: false, current_period_end: new Date(Date.now() + 20 * 86_400_000).toISOString(), cancel_scheduled: provider === 'operator', updated_at: new Date().toISOString(),
    });
    return user;
  }

  it('says to each account whether it has a place on the operator’s page, so the account page can offer a way there to the ones that do', async () => {
    const role = async (cookie?: string) => (await app.inject({ method: 'GET', url: '/api/admin/role', headers: cookie ? { cookie } : {} }));
    expect((await role()).statusCode).toBe(401);
    expect((await role(await as(ADMIN))).json()).toMatchObject({ role: 'admin', jobs: { admin: true } });
    expect((await role(await as(MARKETING))).json()).toMatchObject({ role: 'staff', jobs: { admin: false, support: false, billing: 'off', marketing: 'look' } });
    await createTestUser('plain-account@spine.test');
    expect((await role(await as('plain-account@spine.test'))).json()).toMatchObject({ role: null });
  });

  it('lists what each account pays for, to an administrator only', async () => {
    const paying = await subscriber('sub-paying', 'standin');
    await subscriber('sub-granted', 'operator');
    expect((await app.inject({ method: 'GET', url: '/api/admin/subscriptions' })).statusCode).toBe(401);
    // The marketing role reads the numbers, and the numbers are never a person: this list names one, so it is not theirs.
    expect((await app.inject({ method: 'GET', url: '/api/admin/subscriptions', headers: { cookie: await as(MARKETING) } })).statusCode).toBe(403);
    const res = await app.inject({ method: 'GET', url: '/api/admin/subscriptions', headers: { cookie: await as(ADMIN) } });
    expect(res.statusCode).toBe(200);
    expect(res.json().dashboard).toBeNull();
    const rows = res.json().subscriptions as Array<{ email: string; provider: string; status: string; ends: boolean; interval: string | null }>;
    expect(rows.find(r => r.email === 'sub-paying@spine.test')).toMatchObject({ provider: 'standin', account: paying.id, status: 'active', ends: false, interval: 'month' });
    expect(rows.find(r => r.email === 'sub-granted@spine.test')).toMatchObject({ provider: 'operator', ends: true });
    const saved = { ...process.env };
    try {
      Object.assign(process.env, STAND_IN_ENV);
      expect((await app.inject({ method: 'GET', url: '/api/admin/subscriptions', headers: { cookie: await as(ADMIN) } })).json().dashboard).toBe(STAND_IN.url);
    } finally { process.env = saved; }
  });
});
