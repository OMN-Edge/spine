import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { useSettings } from 'spine-core/config.js';
import { getAccountsStore } from 'spine-core/store/index.js';
import { buildTestApp, loginAs } from './helpers/app.js';
import { createTestUser } from './helpers/seed.js';
import { standInBilling } from './helpers/billing.js';
import { runCli } from '../cli.js';

/** An account deleted in Spine leaves billing first, whoever deletes it, and stays where billing cannot let it go yet. */
describe('an account that leaves', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  let service: ReturnType<typeof standInBilling>;
  const saved = { ...process.env };
  const store = () => getAccountsStore();
  beforeAll(async () => { app = await buildTestApp(); });
  beforeEach(() => { service = standInBilling(); });
  afterEach(() => { process.env = { ...saved }; });
  const leave = async (user: { email: string; password: string }) => app.inject({ method: 'POST', url: '/api/account/delete', headers: { cookie: await loginAs(app, user.email, user.password) }, payload: { confirm: user.email } });
  const cli = async (...args: string[]) => { const said: string[] = []; const code = await runCli(args, { out: l => said.push(l), err: l => said.push(l), readPassword: async () => '' }); return { code, said: said.join('\n') }; };

  it('is deleted at billing before it is deleted here, whether or not it ever paid', async () => {
    const user = await createTestUser('leaves@spine.test');
    let there: unknown = null;
    service.first = c => { if (c.method === 'DELETE') there = store().users.findById(user.id); return undefined; };
    expect((await leave(user)).statusCode).toBe(200);
    expect(await there).not.toBeNull();
    expect(service.of(user.id).deleted).toBe(true);
    expect(await store().users.findById(user.id)).toBeNull();
  });

  it('stays while its purchase is being paid back, and while billing does not answer: nothing is deleted', async () => {
    const user = await createTestUser('stays@spine.test');
    service.of(user.id).withdrawal = true;
    const held = await leave(user);
    expect([held.statusCode, held.json().code]).toEqual([409, 'withdrawal_open']);
    const byHand = await cli('delete-user', user.email, '--yes');
    expect(byHand.code).toBe(1);
    expect(byHand.said).toContain('paid back');
    service.of(user.id).withdrawal = false;
    service.first = () => 'down';
    const down = await leave(user);
    expect([down.statusCode, down.json().code]).toEqual([503, 'billing_unreachable']);
    expect(await store().users.findById(user.id)).not.toBeNull();
    // A deletion that stopped half way, after billing had let it go, goes through when it is asked again.
    service.first = c => (c.method === 'DELETE' ? { status: 410, json: { error: 'gone', code: 'customer_deleted' } } : undefined);
    expect((await leave(user)).statusCode).toBe(200);
    expect(await store().users.findById(user.id)).toBeNull();
  });

  it.skipIf(process.getuid?.() === 0)('is told that its deletion is not finished when its files cannot be removed after billing let it go, is sold nothing meanwhile, and goes when it asks again', async () => {
    const user = await createTestUser('half-gone@spine.test', { createdAt: '2020-01-01T00:00:00.000Z' });
    const cookie = await loginAs(app, user.email, user.password);
    const ask = (url: string, payload: Record<string, unknown>) => app.inject({ method: 'POST', url, headers: { cookie }, payload });
    const backup = mkdtempSync(join(tmpdir(), 'spine-half-gone-'));
    useSettings({ ...process.env, SPINE_BACKUP_DIR: backup } as never);
    const mirrored = join(backup, 'vault', user.id);
    mkdirSync(mirrored, { recursive: true });
    writeFileSync(join(mirrored, 'object'), 'sealed');
    chmodSync(join(backup, 'vault'), 0o500);
    chmodSync(mirrored, 0o500);
    const half = await ask('/api/account/delete', { confirm: user.email });
    expect([half.statusCode, half.json().code]).toEqual([500, 'deletion_unfinished']);
    expect(service.of(user.id).deleted).toBe(true);
    expect(await store().users.findById(user.id)).not.toBeNull();
    expect((await ask('/api/billing/checkout', { interval: 'year' })).json().code).toBe('customer_deleted');
    const byHand = await cli('delete-user', user.email, '--yes');
    expect([byHand.code, byHand.said]).toEqual([1, expect.stringContaining('ask for its deletion again')]);
    chmodSync(join(backup, 'vault'), 0o700);
    chmodSync(mirrored, 0o700);
    expect((await ask('/api/account/delete', { confirm: user.email })).statusCode).toBe(200);
    expect(await store().users.findById(user.id)).toBeNull();
    useSettings(process.env as never);
    rmSync(backup, { recursive: true, force: true });
  });

  it('is deleted by the operator’s command in the same way', async () => {
    const user = await createTestUser('leaves-cli@spine.test');
    expect((await cli('delete-user', user.email, '--yes')).code).toBe(0);
    expect(service.of(user.id).deleted).toBe(true);
  });

  it('asks nothing of billing where there are no plans', async () => {
    process.env.SPINE_BILLING = 'off';
    const user = await createTestUser('leaves-off@spine.test');
    expect((await leave(user)).statusCode).toBe(200);
    expect(service.calls).toEqual([]);
  });
});

describe('a plan the operator gives, with plans on', () => {
  const saved = { ...process.env };
  afterEach(() => { process.env = { ...saved }; });

  it('is given and ended at billing, and refused for an account that pays', async () => {
    const service = standInBilling();
    const user = await createTestUser('given@spine.test', { createdAt: '2020-01-01T00:00:00.000Z' });
    const cli = (...args: string[]) => runCli(args, { out: () => {}, err: () => {}, readPassword: async () => '' });
    expect(await cli('grant-plan', user.email, '--plan=family', '--days=10')).toBe(0);
    const grant = service.calls.find(c => c.method === 'PUT')!;
    expect(grant.body).toMatchObject({ plan: 'family', until: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) });
    expect(await getAccountsStore().plans.get(user.id)).toMatchObject({ kind: 'granted', plan: 'family', status: 'active' });
    expect(await cli('revoke-plan', user.email)).toBe(0);
    expect((await getAccountsStore().plans.get(user.id))?.status).toBe('canceled');
    expect(await cli('grant-plan', user.email, '--plan=big')).toBe(2);
    service.hold(user.id);
    expect(await cli('grant-plan', user.email)).toBe(1);
  });
});
