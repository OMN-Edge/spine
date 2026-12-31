import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getAccountsStore } from 'spine-core/store/index.js';
import { buildTestApp, loginAs } from './helpers/app.js';
import { createTestUser } from './helpers/seed.js';
import { putSubscription } from './helpers/plans.js';
import { standInBilling } from './helpers/billing.js';
import { runCli } from '../cli.js';

const LONG_AGO = '2020-01-01T00:00:00.000Z';
const AHEAD = '2099-01-01T00:00:00.000Z';

/** Accounts whose plan was bought before the billing service was there: Spine's copy says it runs or is owed for, and the service has never had a subscription for them. */
describe('a plan from before the billing service', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  let service: ReturnType<typeof standInBilling>;
  const saved = { ...process.env };
  const store = () => getAccountsStore();
  beforeAll(async () => { app = await buildTestApp(); });
  beforeEach(() => { service = standInBilling(); });
  afterEach(() => { process.env = { ...saved }; });

  let asks = 0;
  const old = async (name: string, plan: Partial<Parameters<typeof putSubscription>[1]> = {}) => {
    const user = await createTestUser(`${name}@spine.test`, { createdAt: LONG_AGO });
    await putSubscription(store(), { user_id: user.id, provider: 'stripe', plan: 'premium', interval: 'year', status: 'active', current_period_end: AHEAD, ...plan });
    return { ...user, cookie: await loginAs(app, user.email, user.password) };
  };
  type Old = Awaited<ReturnType<typeof old>>;
  const buy = (user: Old) => app.inject({ method: 'POST', url: '/api/billing/checkout', headers: { cookie: user.cookie }, payload: { plan: 'family', interval: 'year' }, remoteAddress: `10.78.0.${++asks}` });
  const leave = (user: Old) => app.inject({ method: 'POST', url: '/api/account/delete', headers: { cookie: user.cookie }, payload: { confirm: user.email } });
  const view = async (user: Old) => (await app.inject({ method: 'GET', url: '/api/billing', headers: { cookie: user.cookie } })).json();
  const cli = async (...args: string[]) => { const said: string[] = []; const code = await runCli(args, { out: l => said.push(l), err: l => said.push(l), readPassword: async () => '' }); return { code, said: said.join('\n') }; };

  it('whose payment was owed is closed, and another can be bought', async () => {
    const user = await old('old-owed', { status: 'past_due', current_period_end: LONG_AGO });
    expect((await buy(user)).statusCode).toBe(200);
    expect(await store().plans.get(user.id)).toMatchObject({ status: 'canceled', plan: 'premium' });
    for (const event of service.pay(user.id)) await app.inject({ method: 'POST', url: '/api/billing/events', headers: service.posted(event).headers, payload: service.posted(event).body });
    expect(await store().plans.get(user.id)).toMatchObject({ status: 'active', plan: 'family', cancel_scheduled: false });
  });

  it('paid up to a day ahead is kept to that day and does not renew, and another can be bought over it, before and after the account page has said so', async () => {
    const user = await old('old-active');
    expect((await buy(user)).statusCode).toBe(200);
    expect(await store().plans.get(user.id)).toMatchObject({ status: 'active', cancel_scheduled: true, current_period_end: AHEAD });
    expect(await view(user)).toMatchObject({ plan: 'premium', can_manage: false, can_renew: false, subscription: { ends_at: AHEAD, renews_at: null } });
    expect((await buy(user)).statusCode).toBe(200);
    const looked = await old('old-looked');
    expect(await view(looked)).toMatchObject({ plan: 'premium', subscription: { ends_at: AHEAD } });
    expect((await store().plans.get(looked.id))?.cancel_scheduled).toBe(true);
  });

  it('does not keep the account from being deleted, by its owner or by the operator', async () => {
    for (const [name, over] of [['old-leaves', {}], ['old-leaves-owing', { status: 'past_due', current_period_end: LONG_AGO }]] as const) {
      const user = await old(name, over);
      expect((await leave(user)).statusCode, name).toBe(200);
      expect(await store().users.findById(user.id), name).toBeNull();
    }
    const other = await old('old-leaves-cli');
    expect((await cli('delete-user', other.email, '--yes')).code).toBe(0);
    expect(await store().users.findById(other.id)).toBeNull();
  });

  it('stands where billing does not say so: no answer, or any refusal, closes nothing, sells nothing over it and deletes nothing', async () => {
    const user = await old('old-outage', { status: 'past_due' });
    const refusals = ['down', { status: 401, json: { error: 'no such key' } }, { status: 404, json: { error: 'cannot take payments yet' } }, { status: 410, json: { error: 'gone', code: 'customer_deleted' } }, { status: 502, json: { error: 'busy' } }] as const;
    for (const answer of refusals) {
      service.first = c => (c.method === 'GET' && c.path === `/v1/customers/${user.id}` ? answer : undefined);
      const said = JSON.stringify(answer);
      expect((await buy(user)).json().code, said).toBe('payment_owed');
      expect((await leave(user)).json().code, said).toBe('subscription_active');
      expect((await cli('delete-user', user.email, '--yes')).code, said).toBe(1);
      expect(await store().plans.get(user.id), said).toMatchObject({ status: 'past_due', cancel_scheduled: false });
    }
  });

  it('is no such plan where billing has the subscription, or where the operator gave it', async () => {
    const pays = await old('new-pays');
    service.hold(pays.id);
    expect((await buy(pays)).json().code).toBe('already_subscribed');
    expect((await leave(pays)).json().code).toBe('subscription_active');
    const given = await old('old-given', { provider: 'operator' });
    expect((await buy(given)).json().code).toBe('already_subscribed');
    await view(given);
    expect(await store().plans.get(given.id)).toMatchObject({ kind: 'granted', status: 'active', cancel_scheduled: false });
    // Given with its end marked, as the service gives one.
    const ending = await old('old-given-ending', { provider: 'operator', cancel_scheduled: true });
    expect((await buy(ending)).json().code).toBe('already_subscribed');
  });

  it('given by the operator is ended here only where billing says that it gave none', async () => {
    const user = await old('old-revoked', { provider: 'operator' });
    const status = async () => (await store().plans.get(user.id))?.status;
    for (const answer of [{ status: 401, json: { error: 'no such key' } }, { status: 404, json: { error: 'cannot take payments yet' } }, { status: 502, json: { error: 'busy' } }]) {
      service.first = c => (c.method === 'DELETE' ? answer : undefined);
      const { code, said } = await cli('revoke-plan', user.email);
      expect([code, await status()], said).toEqual([1, 'active']);
      expect(said).toContain('nothing was changed');
    }
    service.first = null;
    expect((await cli('revoke-plan', user.email)).code).toBe(0);
    expect(await status()).toBe('canceled');
    expect((await cli('revoke-plan', user.email)).code).toBe(1);
  });

  it('is counted for the operator from the tables it left, which a newer database does not have', async () => {
    const { code, said } = await cli('old-billing');
    expect([code, said]).toEqual([0, 'this database has nothing of the old billing']);
  });
});
