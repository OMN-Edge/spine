import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getAccountsStore } from 'spine-core/store/index.js';
import { buildTestApp, loginAs } from './helpers/app.js';
import { createTestUser } from './helpers/seed.js';
import { standInBilling, tell } from './helpers/billing.js';
import { resetMailer, type MailMessage } from '../mail/index.js';
import { accountEntitlements } from '../plans/entitlements.js';

/** Withdrawing from a purchase within its fourteen days: asked for in Spine, held by billing, paid back by the operator on billing's dashboard. */
describe('withdrawing from a purchase', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  let service: ReturnType<typeof standInBilling>;
  let sent: MailMessage[];
  const saved = { ...process.env };
  const store = () => getAccountsStore();
  beforeAll(async () => { app = await buildTestApp(); });
  beforeEach(() => { service = standInBilling(); sent = []; resetMailer({ enabled: true, async send(m) { sent.push(m); } }); });
  afterEach(() => { process.env = { ...saved }; resetMailer(null); });
  /** From an address of its own each time: asking is limited by address, and these tests ask more than a person does. */
  let asks = 0;
  const buyer = async (name: string, language = 'en') => {
    const user = await createTestUser(`${name}@spine.test`, { createdAt: '2020-01-01T00:00:00.000Z', language });
    service.hold(user.id);
    const cookie = await loginAs(app, user.email, user.password);
    const view = async () => (await app.inject({ method: 'GET', url: '/api/billing', headers: { cookie } })).json();
    await view();
    return { ...user, view, withdraw: (payload?: Record<string, unknown>) => app.inject({ method: 'POST', url: '/api/billing/withdraw', headers: { cookie }, remoteAddress: `10.78.0.${++asks}`, ...(payload ? { payload } : {}) }), buy: () => app.inject({ method: 'POST', url: '/api/billing/checkout', headers: { cookie }, payload: { interval: 'year' } }) };
  };

  it('finishes a request whose answer was lost: asked again, the plan ends and the buyer is told once', async () => {
    const user = await buyer('wd-lost');
    // Billing has the request; Spine never heard that it was taken.
    service.of(user.id).withdrawal = true;
    // So the account page still offers it, which is the way to finish it.
    expect((await user.view()).withdrawal).toMatchObject({ allowed: true, requested: false });
    expect((await user.withdraw()).json()).toMatchObject({ ok: true });
    expect((await accountEntitlements(user.id))?.plan).toBe('free');
    expect(await store().plans.withdrawalOf(user.id)).not.toBeNull();
    expect((await user.withdraw()).json().code).toBe('withdrawal_open');
    expect(sent.filter(m => m.to === user.email)).toHaveLength(1);
  });

  it('ends the plan when it is asked for, confirms it by mail in the buyer’s language, and sells no other until it is paid back', async () => {
    const user = await buyer('wd-asks', 'ro');
    expect((await user.view()).withdrawal).toMatchObject({ allowed: true, requested: false });
    const asked = await user.withdraw();
    expect(asked.json()).toMatchObject({ ok: true });
    expect(sent.filter(m => m.to === user.email)).toHaveLength(1);
    expect(sent.find(m => m.to === user.email)!.html).toContain('<html lang="ro">');
    expect((await accountEntitlements(user.id))?.plan).toBe('free');
    expect((await user.view()).withdrawal).toMatchObject({ allowed: false, requested: true });
    expect((await user.buy()).json().code).toBe('withdrawal_open');
    // Asked again, billing refuses, and the buyer is not mailed twice.
    expect((await user.withdraw()).json().code).toBe('withdrawal_open');
    expect(sent.filter(m => m.to === user.email)).toHaveLength(1);
    // Paid back on billing's dashboard.
    service.of(user.id).withdrawal = false;
    await tell(app, service, service.event('withdrawal.decided', { customer: user.id, refunded_minor: 4900, currency: 'EUR' }));
    expect(sent.filter(m => m.to === user.email)).toHaveLength(2);
    expect((await user.buy()).statusCode).toBe(200);
  });

  it('is refused after the fourteen days, and leaves the plan as it is', async () => {
    const user = await buyer('wd-late');
    service.of(user.id).paidAt = new Date(Date.now() - 15 * 86_400_000).toISOString();
    expect((await user.withdraw()).json().code).toBe('withdrawal_not_allowed');
    expect(await store().plans.withdrawalOf(user.id)).toBeNull();
    expect((await accountEntitlements(user.id))?.plan).toBe('premium');
    expect(sent).toEqual([]);
  });

  it('keeps the request when the plan cannot be ended at once: billing goes on trying, and says when it has', async () => {
    const user = await buyer('wd-slow');
    service.first = c => (c.path.endsWith('/subscription/end') ? 'down' : undefined);
    expect((await user.withdraw()).statusCode).toBe(200);
    expect(await store().plans.withdrawalOf(user.id)).not.toBeNull();
    expect((await accountEntitlements(user.id))?.plan).toBe('premium');
    service.hold(user.id, { status: 'canceled', updated_at: new Date(Date.now() + 1000).toISOString() });
    await tell(app, service, service.changed(user.id, []));
    expect((await accountEntitlements(user.id))?.plan).toBe('free');
  });

  it('is not said to be asked for when billing did not take it', async () => {
    const user = await buyer('wd-down');
    service.first = () => 'down';
    expect((await user.withdraw()).json().code).toBe('billing_unreachable');
    expect(await store().plans.withdrawalOf(user.id)).toBeNull();
    expect(sent).toEqual([]);
  });

  it('tells the operator when the confirmation could not be mailed, so the buyer is written to', async () => {
    process.env.SPINE_ALERT_EMAIL = 'desk@spine.test';
    const user = await buyer('wd-unmailed');
    resetMailer({ enabled: true, async send(m) { if (m.to === user.email) throw new Error('refused'); sent.push(m); } });
    expect((await user.withdraw()).statusCode).toBe(200);
    expect(sent.find(m => m.to === 'desk@spine.test')!.text).toContain('could not be mailed to the buyer');
  });

  it('confirms what was declared: the name given, the purchase, where the confirmation went, and the day and the time', async () => {
    const user = await buyer('wd-says');
    expect((await user.view()).withdraw_as).toEqual({ name: null, email: user.email });
    expect((await user.withdraw({ name: 'x'.repeat(201) })).statusCode).toBe(400);
    expect((await user.withdraw({ name: '  Ana\n  Exemplu ' })).statusCode).toBe(200);
    const mail = sent.find(m => m.to === user.email)!;
    for (const said of ['Ana Exemplu', 'Premium, by the year', user.email]) expect(mail.text).toContain(said);
    expect(mail.text).toMatch(/\d{1,2}:\d{2}/);
    // The name is the confirmation's alone: nothing of it goes to the operator.
    for (const m of sent.filter(m => m.to !== user.email)) expect(m.text).not.toContain('Exemplu');
  });
});
