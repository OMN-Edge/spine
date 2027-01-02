import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { getAccountsStore } from 'spine-core/store/index.js';
import { buildTestApp, loginAs } from './helpers/app.js';
import { createTestUser, giveJob } from './helpers/seed.js';
import { sealedBody } from './helpers/sealed.js';
import { auth, codeOf, openSession, redeemClinic } from './helpers/dpop.js';
import { standInBilling, tell } from './helpers/billing.js';
import { runCli } from '../cli.js';
import { deleteAccount } from '../identity/index.js';
import { resetMailer, type MailMessage } from '../mail/index.js';
import { appOfCustomer, clinicLimits, reviewApp, reviewClinicApps } from '../billing/clinics.js';
import { useLines } from '../plans/clinic-prices.js';

/**
 * Paying for an app's clinics through the composed app (docs/billing.md, "Clinics"; SECURITY.md M-45, M-62): the free months, setting billing up, a month told to billing once, one above the
 * maximum, what is refused when something is owed and what is not, who may see and change any of it, and an app whose developer leaves. The billing service is the stand-in; names are invented.
 */
const BACK = 'https://clinic-app.example/after-spine';
const b64 = (n: number) => randomBytes(n).toString('base64url');
const DAY = 86_400_000;
const GB = 1024 ** 3;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();

describe('paying for an app’s clinics', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  let service: ReturnType<typeof standInBilling>;
  let sent: MailMessage[];
  let desk: string;
  const cookies: Record<string, string> = {};
  const saved = { ...process.env };
  const store = () => getAccountsStore();
  const rows = () => store().clinicBilling;
  beforeAll(async () => {
    app = await buildTestApp({ admin: { admins: () => new Set(), secondStep: false } });
    for (const e of ['cb-dev', 'cb-other', 'cb-ana', 'cb-boris', 'cb-desk', 'cb-next']) await createTestUser(`${e}@spine.test`);
    await giveJob('cb-desk@spine.test', { support: true }, false);
    desk = await loginAs(app, 'cb-desk@spine.test');
    for (const who of ['dev', 'other', 'boris', 'next']) cookies[who] = await loginAs(app, `cb-${who}@spine.test`);
  });
  beforeEach(() => { service = standInBilling(); service.byUse = true; sent = []; resetMailer({ enabled: true, async send(m) { sent.push(m); } }); });
  afterEach(() => { process.env = { ...saved }; resetMailer(null); vi.restoreAllMocks(); });
  afterAll(async () => { await app.close(); });

  const newApp = async (who = 'dev', name = 'Clinica Exemplu'): Promise<string> => {
    const user = (await store().users.findByEmail(`cb-${who}@spine.test`))!;
    const id = randomBytes(16).toString('base64url');
    await store().apps.register(user.id, { id, name, contact: '', redirect_uris: [BACK], sign_key: b64(32), box_key: b64(32), secret_hash: null }, ago(400));
    await store().apps.decide(id, 'open', null, 'desk', ago(400));
    return id;
  };
  // Each from an address of its own: the limits of an address are not what is tested.
  let asked = 0;
  const ask = (who: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: Record<string, unknown>) => app.inject({ method, url, remoteAddress: `10.1.${(asked += 1) >> 8}.${asked & 255}`, headers: { cookie: cookies[who]! }, ...(payload ? { payload } : {}) });
  const at = (id: string, rest = '') => `/api/clinic-apps/${id}/billing${rest}`;
  /** A clinic of the app with one patient treated now, kept straight in the store. */
  const clinicOf = async (appId: string, name = 'Clinica Nord', size = 1000, when = new Date().toISOString()) => {
    const id = b64(16), member = b64(16), file = b64(16);
    await store().backbone.createClinic((await store().users.findByEmail('cb-ana@spine.test'))!.id, { id, app_id: appId, name, recovery_key: 'rk', access: 'care_team_and_admins', recovery_wrapped: 'rw', recovery_mark: 'rm', member: { id: member, public_key: 'pk', wrapped: 'w', start_mark: 'sm' } }, ago(300));
    await store().backbone.createCareFile(id, { file_id: file, created_by: member, care_team: [member], keys: [{ member_id: member, public_key: 'pk', wrapped: 'w' }], recovery_wrapped: 'r', stale: false }, ago(300));
    await store().backbone.putRecord(id, { id: b64(16), clinic_id: id, file_id: file, key_version: 1, size, created_by: member, created_at: when }, 1e13, 'care');
    return id;
  };
  const subscribe = async (id: string, ceiling = 50_00) => {
    const r = await ask('dev', 'POST', at(id, '/checkout'), { ceiling_minor: ceiling });
    expect(r.statusCode, r.body).toBe(200);
    const ref = service.checkouts.at(-1)!.ref;
    for (const e of service.pay(ref)) expect((await tell(app, service, e)).statusCode).toBe(200);
    return ref;
  };

  it('gives an app three free months from the first time it is looked at, and shows what its clinics would cost', async () => {
    const id = await newApp();
    await clinicOf(id); await clinicOf(id, 'Clinica Sud', 60 * GB);
    const view = (await ask('dev', 'GET', at(id))).json();
    expect(view).toMatchObject({ enabled: true, currency: 'EUR', prices: { small: 1900, medium: 4900, large: 9900, storage: 1500 }, total_minor: 1900 + 3400, subscription: null, had_plan: false, unpaid_since: null, stopped: false, period: { free: true } });
    expect(view.clinics).toEqual([expect.objectContaining({ name: 'Clinica Nord', treated: 1, patients: 1, charge: { plan: 'small', extra: 0, total_minor: 1900 } }), expect.objectContaining({ name: 'Clinica Sud', charge: { plan: 'small', extra: 1, total_minor: 3400 } })]);
    const free = Date.parse(view.free_until) - Date.now();
    expect(free).toBeGreaterThan(88 * DAY); expect(free).toBeLessThan(93 * DAY);
    await reviewClinicApps(store());
    expect((await rows().get(id))!.free_until).toBe(view.free_until);
  });

  it('is nobody’s but the account’s that registered the app', async () => {
    const id = await newApp();
    await ask('dev', 'GET', at(id));
    for (const [method, rest, body] of [['GET', ''], ['POST', '/checkout', { ceiling_minor: 5000 }], ['POST', '/ceiling'], ['POST', '/portal'], ['POST', '/retry'], ['PUT', '/renewal', { renews: false }], ['GET', '/invoices'], ['POST', '/invoices/pdf', { ref: 'x' }], ['GET', '/invoice-pdf/x?t=1.a']] as Array<['GET' | 'POST' | 'PUT', string, Record<string, unknown>?]>) {
      expect((await ask('other', method, at(id, rest), body)).statusCode, `${method} ${rest}`).toBe(404);
      expect((await app.inject({ method, url: at(id, rest), ...(body ? { payload: body } : {}) })).statusCode, `${method} ${rest} signed out`).toBe(401);
    }
  });

  it('is not offered where clinic plans are not on sale, and asks nothing of an app then', async () => {
    service.byUse = false;
    const id = await newApp();
    await clinicOf(id);
    expect((await ask('dev', 'GET', at(id))).json()).toEqual({ enabled: false });
    await reviewClinicApps(store());
    expect(await rows().get(id)).toBeNull();
    expect((await app.inject({ method: 'GET', url: '/api/pricing' })).json().clinics).toBeNull();
  });

  it('sets billing up with a maximum, for the app and not the account, and charges nothing that day', async () => {
    const id = await newApp();
    await ask('dev', 'GET', at(id));
    for (const ceiling_minor of [undefined, 0, 999, 10.5, '5000', 1e9]) expect((await ask('dev', 'POST', at(id, '/checkout'), { ceiling_minor })).statusCode).toBe(400);
    expect((await clinicLimits(id)).bytes).toBe(50 * GB);
    const ref = await subscribe(id, 7000);
    expect(ref).toBe(`app_${id}_1`);
    expect(appOfCustomer(ref)).toEqual({ appId: id, payer: 1 });
    expect(service.checkouts.at(-1)).toMatchObject({ ceiling: 7000, email: 'cb-dev@spine.test' });
    expect((await ask('dev', 'GET', at(id, '?paid=1'))).json()).toMatchObject({ subscription: { status: 'active', live: true, ends_at: null }, ceiling_minor: 7000, had_plan: true });
    expect((await ask('dev', 'GET', at(id, '/invoices'))).json()).toMatchObject({ total: 0 });
    expect((await ask('dev', 'POST', at(id, '/checkout'), { ceiling_minor: 5000 })).json().code).toBe('already_subscribed');
    // Nothing is paid yet in the free months: the room of the largest size. The whole bound comes with them over.
    expect((await clinicLimits(id)).bytes).toBe(500 * GB);
    expect((await clinicLimits(id, Date.now() + 100 * DAY)).bytes).toBe(2048 * GB);
    expect((await ask('dev', 'POST', at(id, '/ceiling'))).json().url).toContain('/use/');
    expect((await ask('dev', 'PUT', at(id, '/renewal'), { renews: false })).json().renews).toBe(false);
    expect((await ask('dev', 'GET', at(id))).json().subscription.ends_at).toEqual(expect.any(String));
  });

  it('tells billing of a month once it is over: nothing for one that began in the free months, and what was used after', async () => {
    const id = await newApp();
    await ask('dev', 'GET', at(id));
    await clinicOf(id, 'Nord', 1000, ago(-1)); await clinicOf(id, 'Sud', 60 * GB, ago(-1));
    const ref = await subscribe(id);
    expect((await tell(app, service, service.monthOver(ref))).statusCode).toBe(200);
    expect(service.useBill(ref)).toMatchObject({ state: 'ready', total_minor: 0, lines: [] });
    for (const e of service.chargeUse(ref)) await tell(app, service, e);
    expect(service.of(ref).invoices).toHaveLength(0);
    // The next month begins with the free ones over: written in it, and told.
    await shorten(id, ago(1));
    const { period } = service.useBill(ref);
    await clinicOf(id, 'Est', 1000, new Date(Date.parse(period.from) + DAY).toISOString());
    const over = service.monthOver(ref);
    expect((await tell(app, service, over)).statusCode).toBe(200);
    expect(service.useBill(ref).lines.map(l => [l.product, l.quantity])).toEqual([['clinic_small', 3], ['clinic_storage', 1]]);
    // Asked again after more was kept: the list told first stands.
    await clinicOf(id, 'Vest', 1000);
    expect((await tell(app, service, { ...over, id: 'evt_again_use' })).statusCode).toBe(200);
    expect(service.useBill(ref).total_minor).toBe(3 * 1900 + 1500);
  });
  /** Ends an app's free months at another time than they were given: the store has no way to, on purpose. */
  const shorten = async (id: string, until: string) => {
    const get = rows().get.bind(rows());
    vi.spyOn(rows(), 'get').mockImplementation(async asked => { const b = await get(asked); return b && asked === id ? { ...b, free_until: until } : b; });
  };

  it('has the event come again while billing does not take the month, and makes up for one that never came', async () => {
    const id = await newApp();
    await rows().start(id, ago(100));
    await clinicOf(id);
    const ref = await subscribe(id);
    const over = service.monthOver(ref);
    service.first = c => (c.path.endsWith('/use') ? 'down' : undefined);
    expect((await tell(app, service, over)).statusCode).toBeGreaterThanOrEqual(500);
    service.first = null;
    expect(service.useBill(ref).state).toBe('none');
    // Past its end with no list: the hourly job sends it.
    service.of(ref).subscription!.current_period_end = new Date(Date.now() - 1000).toISOString();
    service.of(ref).use!.from = ago(30);
    await reviewApp(store(), id);
    expect(service.useBill(ref)).toMatchObject({ state: 'ready', total_minor: 1900 });
  });

  it('tells the developer of a month above the maximum, and of one that comes near it, once each', async () => {
    const id = await newApp();
    await rows().start(id, ago(100));
    await clinicOf(id);
    const ref = await subscribe(id, 2000);
    await reviewApp(store(), id); await reviewApp(store(), id);
    expect(sent.filter(m => m.subject.includes('close to your monthly maximum'))).toHaveLength(1);
    service.agree(ref, 1000);
    await tell(app, service, service.monthOver(ref));
    for (const e of service.chargeUse(ref)) expect((await tell(app, service, e)).statusCode).toBe(200);
    await reviewApp(store(), id);
    const over = sent.filter(m => m.subject.startsWith('Agree to the last month'));
    expect(over).toHaveLength(1);
    expect(over[0]!.text).toContain('19');
    expect((await ask('dev', 'GET', at(id))).json()).toMatchObject({ over: { total_minor: 1900 }, unpaid_since: expect.any(String), stopped: false });
    service.agree(ref, 9000);
    for (const e of service.chargeUse(ref)) await tell(app, service, e);
    expect(await rows().get(id)).toMatchObject({ unpaid_since: null, over_since: null });
    expect(sent.at(-1)!.subject).toBe('The invoice for Clinica Exemplu');
  });

  it('mails before the free months end, when something is owed, before writing stops and when it has, and is quiet where nothing would be charged', async () => {
    const id = await newApp(), idle = await newApp('dev', 'Goală');
    await clinicOf(id);
    const start = Date.now();
    for (const a of [id, idle]) await rows().start(a, new Date(start + 10 * DAY).toISOString());
    const day = async (n: number) => { sent = []; for (const a of [id, idle]) { await reviewApp(store(), a, new Date(start + n * DAY)); await reviewApp(store(), a, new Date(start + n * DAY)); } return sent.map(m => m.subject); };
    // The clinic's patient was written to this month: patients on file keep it charged in the next ones.
    expect(await day(0)).toEqual([expect.stringMatching(/^The free months of Clinica Exemplu end on /)]);
    expect(await day(11)).toEqual(['Set up billing for Clinica Exemplu']);
    expect(await day(20)).toEqual([]);
    expect(await day(36)).toEqual([expect.stringMatching(/^From .* the clinics of Clinica Exemplu can add no records$/)]);
    expect(await day(42)).toEqual(['The clinics of Clinica Exemplu can no longer add records']);
    expect(await rows().get(idle)).toMatchObject({ unpaid_since: null });
    expect(await clinicLimits(id, start + 40 * DAY)).toMatchObject({ stopped: false });
    expect(await clinicLimits(id, start + 42 * DAY)).toMatchObject({ stopped: true });
  });

  it('refuses what a clinic adds once something is owed for thirty days, and nothing else; setting billing up opens it again', async () => {
    const id = await newApp();
    await ask('dev', 'GET', at(id));
    const verifier = b64(48);
    const consent = (await app.inject({ method: 'POST', url: '/api/oauth/consent', headers: { cookie: cookies.boris! }, payload: { version: 0, client_id: id, redirect_uri: BACK, scope: ['openid', 'clinic'], code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', sealed: null } })).json();
    const session = (await openSession(app, (await redeemClinic(app, { code: codeOf(consent.redirect), client_id: id, redirect_uri: BACK, code_verifier: verifier })).tokens.access_token)).json().session;
    const bb = async (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown, headers: Record<string, string> = {}) =>
      app.inject({ method, url, headers: { ...auth(session, method, url), origin: 'https://clinic-app.example', ...headers }, ...(payload !== undefined ? { payload: (await sealedBody(method, url, payload)) as Record<string, unknown> } : {}) });
    const clinicBody = () => ({ name: 'Clinica Exemplu', public_key: b64(32), wrapped: b64(80), recovery_key: b64(32), recovery_wrapped: b64(80) });
    const made = (await bb('POST', '/api/backbone/clinics', clinicBody())).json().clinic.id;
    const records = `/api/backbone/clinics/${made}/files/f-1/records`, bytes = { 'content-type': 'application/octet-stream', 'x-key-version': '1' };
    const write = () => bb('POST', records, randomBytes(500), bytes);
    const first = (await write()).json().record.id;
    await rows().setUnpaid(id, ago(31));
    for (const refused of [await write(), await bb('POST', '/api/backbone/clinics', clinicBody()), await bb('POST', `/api/backbone/clinics/${made}/files/f-1/uploads`, { size: 30_000_000, key_version: 1 })]) {
      expect(refused.statusCode, refused.body).toBe(402);
      expect(refused.json().code).toBe('unpaid');
    }
    const read = `/api/backbone/clinics/${made}/records/${first}`;
    expect((await bb('GET', read)).rawPayload).toHaveLength(500);
    expect((await bb('GET', `/api/backbone/clinics/${made}/files`)).json().files).toHaveLength(1);
    // What was read is counted for the clinic.
    const today = new Date();
    expect((await rows().use(id, ago(1), new Date(today.getTime() + DAY).toISOString())).find(c => c.id === made)).toMatchObject({ read_bytes: 500, stored_bytes: 500 });
    await subscribe(id);
    expect((await rows().get(id))!.unpaid_since).toBeNull();
    expect((await write()).statusCode).toBe(200);
    // With billing off nothing is refused.
    await rows().setUnpaid(id, ago(31));
    process.env.SPINE_BILLING = 'off';
    expect((await write()).statusCode).toBe(200);
  });

  it('shows an invoice to the developer alone, by a link for that app', async () => {
    const id = await newApp(), second = await newApp();
    for (const a of [id, second]) await rows().start(a, ago(100));
    await clinicOf(id);
    const ref = await subscribe(id);
    await tell(app, service, service.monthOver(ref));
    for (const e of service.chargeUse(ref)) await tell(app, service, e);
    const { invoices } = (await ask('dev', 'GET', at(id, '/invoices'))).json();
    expect(invoices).toEqual([expect.objectContaining({ total_minor: 1900 })]);
    const { url } = (await ask('dev', 'POST', at(id, '/invoices/pdf'), { ref: invoices[0].ref })).json();
    const pdf = await ask('dev', 'GET', url);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.headers['cache-control']).toContain('no-store');
    expect((await ask('other', 'GET', url)).statusCode).toBe(404);
    expect((await ask('dev', 'GET', url.replace(id, second))).statusCode).toBe(404);
    expect((await ask('dev', 'POST', at(second, '/invoices/pdf'), { ref: invoices[0].ref })).statusCode).toBe(404);
  });

  it('bills nothing for an app Spine closed, and ends its plan with the month', async () => {
    const id = await newApp();
    await rows().start(id, ago(100));
    await clinicOf(id);
    const ref = await subscribe(id);
    await store().apps.close(id, 'why', 'desk', new Date().toISOString());
    await reviewApp(store(), id);
    expect(service.of(ref).subscription!.cancel_scheduled).toBe(true);
    await tell(app, service, service.monthOver(ref));
    expect(service.useBill(ref)).toMatchObject({ state: 'ready', total_minor: 0 });
    expect(await rows().get(id)).toMatchObject({ unpaid_since: null, cancel_scheduled: true });
  });

  it('lets an app’s payer go with the account, and has the next developer set billing up as another customer', async () => {
    const leaver = await createTestUser('cb-leaver@spine.test');
    cookies.leaver = await loginAs(app, 'cb-leaver@spine.test');
    const id = await newApp('leaver');
    await rows().start(id, ago(100));
    await clinicOf(id);
    await ask('leaver', 'POST', at(id, '/checkout'), { ceiling_minor: 5000 });
    const old = `app_${id}_1`;
    for (const e of service.pay(old)) await tell(app, service, e);
    await deleteAccount(leaver.id);
    expect(service.of(old).deleted).toBe(true);
    expect(await rows().get(id)).toMatchObject({ payer: 2, status: null });
    // A late word of the one who left changes nothing.
    service.hold(old, { plan: 'clinics', interval: 'month' });
    await tell(app, service, service.changed(old, ['renewed']));
    expect(await rows().get(id)).toMatchObject({ payer: 2, status: null });
    expect((await app.inject({ method: 'POST', url: `/api/admin/clinic-apps/${id}/developer`, headers: { cookie: desk }, payload: { email: 'cb-next@spine.test' } })).statusCode).toBe(200);
    expect((await ask('next', 'GET', at(id))).json()).toMatchObject({ subscription: null });
    expect((await ask('next', 'POST', at(id, '/checkout'), { ceiling_minor: 5000 })).statusCode).toBe(200);
    expect(service.checkouts.at(-1)!.ref).toBe(`app_${id}_2`);
  });

  it('gives no days more to an app that stopped its billing, so stopping and starting again is never a free month', async () => {
    const id = await newApp();
    await rows().start(id, ago(100));
    await clinicOf(id);
    const ref = await subscribe(id);
    await ask('dev', 'PUT', at(id, '/renewal'), { renews: false });
    expect(await clinicLimits(id)).toMatchObject({ stopped: false });
    await endPlan(ref);
    expect(await clinicLimits(id)).toEqual({ stopped: true, bytes: 50 * GB });
    expect(await rows().get(id)).toMatchObject({ month_unpaid: false });
    await subscribe(id);
    expect(await clinicLimits(id)).toMatchObject({ stopped: false });
  });
  const endPlan = async (ref: string) => {
    Object.assign(service.of(ref).subscription!, { status: 'canceled', current_period_end: new Date().toISOString(), updated_at: new Date().toISOString() });
    await tell(app, service, service.changed(ref, ['ended']));
  };

  it('sets no billing up again after a month that was never paid, until the operator says it was', async () => {
    const id = await newApp();
    await rows().start(id, ago(100));
    await clinicOf(id);
    const ref = await subscribe(id, 1000);
    await tell(app, service, service.monthOver(ref));
    for (const e of service.chargeUse(ref)) await tell(app, service, e);
    await endPlan(ref);
    expect((await ask('dev', 'GET', at(id))).json()).toMatchObject({ month_unpaid: true });
    expect((await ask('dev', 'POST', at(id, '/checkout'), { ceiling_minor: 5000 })).json().code).toBe('month_unpaid');
    const said: string[] = [];
    const io = { out: (l: string) => { said.push(l); }, err: (l: string) => { said.push(l); }, readPassword: async () => '' };
    expect(await runCli(['clinic-month-paid', id], io)).toBe(0);
    expect(await runCli(['clinic-month-paid', id], io)).toBe(1);
    await subscribe(id);
    expect(await clinicLimits(id)).toMatchObject({ stopped: false });
  });

  it('notes nothing as owed for a month that was paid just before its plan ended', async () => {
    const id = await newApp();
    await rows().start(id, ago(100));
    await clinicOf(id);
    const ref = await subscribe(id, 1000);
    await tell(app, service, service.monthOver(ref));
    for (const e of service.chargeUse(ref)) await tell(app, service, e);
    service.agree(ref, 9000);
    const paid = service.chargeUse(ref);
    await endPlan(ref);
    expect((await rows().get(id))!.month_unpaid).toBe(true);
    for (const e of paid) await tell(app, service, e);
    expect(await rows().get(id)).toMatchObject({ month_unpaid: false, over_since: null });
  });

  it('looks at an app that waits for a second review as before, and lets it be paid for', async () => {
    const id = await newApp();
    await rows().start(id, ago(1));
    await clinicOf(id);
    const a = (await store().apps.byId(id))!;
    await store().apps.change(a.user_id!, id, { name: a.name, contact: a.contact, redirect_uris: [BACK, 'https://clinic-app.example/other'] } as never, new Date().toISOString());
    expect((await store().apps.byId(id))!.state).toBe('review');
    await reviewClinicApps(store());
    expect((await rows().get(id))!.unpaid_since).not.toBeNull();
    await subscribe(id);
    expect((await rows().get(id))!.unpaid_since).toBeNull();
  });

  it('starts no days for an app with no developer, and sends a mail again that did not go', async () => {
    const id = await newApp();
    await rows().start(id, ago(1));
    await clinicOf(id);
    resetMailer({ enabled: true, async send() { throw new Error('the mailer is down'); } });
    await reviewApp(store(), id);
    resetMailer({ enabled: true, async send(m) { sent.push(m); } });
    await reviewApp(store(), id); await reviewApp(store(), id);
    expect(sent.map(m => m.subject)).toEqual(['Set up billing for Clinica Exemplu']);
    const byId = store().apps.byId.bind(store().apps);
    vi.spyOn(store().apps, 'byId').mockImplementation(async asked => { const a = await byId(asked); return a && asked === id ? { ...a, user_id: null } : a; });
    await reviewApp(store(), id);
    expect((await rows().get(id))!.unpaid_since).toBeNull();
  });

  it('adds the clinics of each size up, and the extras of them all', () => {
    expect(useLines([null, { plan: 'small', extra: 2, total_minor: null }, { plan: 'large', extra: 1, total_minor: null }, { plan: 'small', extra: 0, total_minor: null }])).toEqual([{ product: 'clinic_small', quantity: 2 }, { product: 'clinic_large', quantity: 1 }, { product: 'clinic_storage', quantity: 3 }]);
  });
});
