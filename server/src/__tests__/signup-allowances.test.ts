import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { buildTestApp } from './helpers/app.js';
import { getAccountsStore } from 'spine-core/store/index.js';
import { resetMailer, type Mailer, type MailMessage } from '../mail/index.js';
import { runCli } from '../cli.js';
import { JOBS } from '../jobs.js';

/**
 * An address let in before it asks (SECURITY.md M-44), under SPINE_REGISTRATION=approval: its account is approved when the confirmation link is used,
 * so the link, not who signed up first, decides whose it is (S-98). Set on the command line only, and only with a mailer.
 */

let app: Awaited<ReturnType<typeof buildTestApp>>;
let sent: MailMessage[];
let mailerEnabled: boolean;
const fakeMailer: Mailer = { get enabled() { return mailerEnabled; }, async send(message) { sent.push(message); } };

const PASSWORD = 'a-brand-new-password';
const CONSENT = { consent_health_data: true, accept_terms: true };
const lines: string[] = [];
const io = { out: (l: string) => lines.push(l), err: (l: string) => lines.push(l), readPassword: async () => '' };

beforeEach(async () => {
  sent = [];
  lines.length = 0;
  mailerEnabled = true;
  resetMailer(fakeMailer);
  vi.stubEnv('SPINE_REGISTRATION', 'approval');
  app = await buildTestApp({ accounts: { registration: 'approval', instance: 'private' } });
});
afterEach(async () => { await app.close(); resetMailer(null); vi.unstubAllEnvs(); });

const post = (url: string, payload: unknown) => app.inject({ method: 'POST', url, payload: payload as object });
const register = (email: string, password = PASSWORD) => post('/api/auth/register', { email, password, ...CONSENT });
const signIn = (email: string, password = PASSWORD) => post('/api/auth/login', { email, password });
const linkTo = async (email: string, nth = 0) => {
  await new Promise(r => setTimeout(r, 30));
  return /\/verify#(?:token=)?([^\s"]+)/.exec(sent.filter(m => m.to === email)[nth]!.text)![1];
};

describe('an address allowed before it signs up', () => {
  it('is answered as a stranger is, and is in once the link is used, with no approval step', async () => {
    const stranger = await register('stranger@example.com');
    expect(await runCli(['allow-signup', 'Ana@Example.com'], io)).toBe(0);
    const allowed = await register('ana@example.com');
    // The page says nothing of the list.
    expect(allowed.statusCode).toBe(stranger.statusCode);
    expect(allowed.json()).toEqual(stranger.json());
    expect((await signIn('ana@example.com')).statusCode).not.toBe(200);
    const confirmed = await post('/api/auth/verify', { token: await linkTo('ana@example.com') });
    expect(confirmed.json()).toEqual({ ok: true });
    expect((await signIn('ana@example.com')).statusCode).toBe(200);
    // Spent: the list no longer holds it.
    lines.length = 0;
    expect(await runCli(['allowed-signups'], io)).toBe(0);
    expect(lines.join('\n')).not.toContain('ana@example.com');
  });

  it('lets in the person whose link is used, not whoever signed up first with the address', async () => {
    expect(await runCli(['allow-signup', 'ana@example.com'], io)).toBe(0);
    await register('ana@example.com', 'somebody-elses-password');
    await register('ana@example.com');
    // The person opens the link of the sign-up they made.
    expect((await post('/api/auth/verify', { token: await linkTo('ana@example.com', 1) })).json()).toEqual({ ok: true });
    expect((await signIn('ana@example.com')).statusCode).toBe(200);
    expect((await signIn('ana@example.com', 'somebody-elses-password')).statusCode).toBe(401);
  });

  it('lets in an address that asked before it was allowed, once it confirms', async () => {
    await register('ana@example.com');
    const token = await linkTo('ana@example.com');
    expect(await runCli(['allow-signup', 'ana@example.com'], io)).toBe(0);
    expect((await post('/api/auth/verify', { token })).json()).toEqual({ ok: true });
    expect((await signIn('ana@example.com')).statusCode).toBe(200);
  });

  it('waits for approval as today when the allowance has ended or was removed', async () => {
    expect(await runCli(['allow-signup', 'ended@example.com'], io)).toBe(0);
    await getAccountsStore().allowances.allow('ended@example.com', '2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z');
    await register('ended@example.com');
    expect((await post('/api/auth/verify', { token: await linkTo('ended@example.com') })).json()).toEqual({ ok: true, waiting: true });

    expect(await runCli(['allow-signup', 'removed@example.com'], io)).toBe(0);
    expect(await runCli(['allow-signup-remove', 'removed@example.com'], io)).toBe(0);
    await register('removed@example.com');
    expect((await post('/api/auth/verify', { token: await linkTo('removed@example.com') })).json()).toEqual({ ok: true, waiting: true });
    expect((await signIn('removed@example.com')).json()).toMatchObject({ code: 'awaiting_approval' });
  });

  it('is refused with no mailer, since whoever typed the address first would have the account', async () => {
    mailerEnabled = false;
    expect(await runCli(['allow-signup', 'ana@example.com'], io)).toBe(2);
    expect(lines.join('\n')).toContain('no mailer');
    expect(await getAccountsStore().allowances.list(new Date().toISOString())).toEqual([]);
  });

  it('is refused under another registration mode, and for an address that is an account already', async () => {
    vi.stubEnv('SPINE_REGISTRATION', 'operator');
    expect(await runCli(['allow-signup', 'ana@example.com'], io)).toBe(2);
    vi.stubEnv('SPINE_REGISTRATION', 'approval');
    await register('waits@example.com');
    await post('/api/auth/verify', { token: await linkTo('waits@example.com') });
    // Confirmed and waiting: approve-user is what lets them in.
    expect(await runCli(['allow-signup', 'waits@example.com'], io)).toBe(1);
    expect(lines.join('\n')).toContain('approve-user');
  });

  it('refuses an administrator’s address, which is approved by hand once it is confirmed (S-138)', async () => {
    vi.stubEnv('SPINE_ADMIN_EMAILS', 'boss@example.com');
    expect(await runCli(['allow-signup', 'boss@example.com'], io)).toBe(2);
    // Put on the list some other way, it still does not approve the account.
    await getAccountsStore().allowances.allow('boss@example.com', new Date().toISOString(), new Date(Date.now() + 86_400_000).toISOString());
    await register('boss@example.com');
    expect((await post('/api/auth/verify', { token: await linkTo('boss@example.com') })).json()).toEqual({ ok: true, waiting: true });
  });

  it('checks the days, holds at most 500 addresses, and the hourly work removes those that ended', async () => {
    expect(await runCli(['allow-signup', 'ana@example.com', '--days=91'], io)).toBe(2);
    expect(await runCli(['allow-signup', 'ana@example.com', '--days=0'], io)).toBe(2);
    const store = getAccountsStore();
    const until = new Date(Date.now() + 86_400_000).toISOString();
    for (let i = 0; i < 500; i++) await store.allowances.allow(`person${i}@example.com`, new Date().toISOString(), until);
    expect(await runCli(['allow-signup', 'one-more@example.com'], io)).toBe(1);
    // Moving the end of one already on the list is not adding one.
    expect(await runCli(['allow-signup', 'person7@example.com', '--days=30'], io)).toBe(0);
    await store.allowances.allow('ended@example.com', '2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z');
    expect(await store.allowances.count()).toBe(501);
    await JOBS.find(job => job.name === 'removing ended sign-up allowances')!.run();
    expect(await store.allowances.count()).toBe(500);
  });
});
