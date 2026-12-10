import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runCli, type CliIo } from '../cli.js';
import { resetStore, getAccountsStore } from 'spine-core/store/index.js';
import { verifyPassword } from '../identity/index.js';
import { createMailer } from '../mail/index.js';
import { loadConfig } from '../config.js';
import { ConfigError } from 'spine-core/config.js';
import { isLocalInstance } from '../sandbox-host.js';
import { SANDBOX_PEOPLE } from '../sandbox.js';
import { createTestUser } from './helpers/seed.js';

/** A test copy of Spine for building a clinic's app (docs/integrations.md, "Testing an app"). */

function io(): CliIo & { out_: string[]; err_: string[] } {
  const out_: string[] = [];
  const err_: string[] = [];
  return { out_, err_, out: l => out_.push(l), err: l => err_.push(l), readPassword: async () => '' };
}

const domainBefore = process.env.SPINE_DOMAIN;
beforeEach(() => resetStore());
afterEach(() => { if (domainBefore === undefined) delete process.env.SPINE_DOMAIN; else process.env.SPINE_DOMAIN = domainBefore; });

describe('what counts as a test copy', () => {
  it('is this machine, a name under .localhost or .test, or no address at all', () => {
    for (const d of [undefined, '', 'localhost', 'localhost:5173', '127.0.0.1:3000', '[::1]:8080', 'spine.localhost', 'spine.example.test:4000']) expect(isLocalInstance({ SPINE_DOMAIN: d }), String(d)).toBe(true);
    for (const d of ['spinevault.eu', 'localhost.example.com', 'spine.test.example.com', 'test', '127.0.0.2', '[::1]@evil.com', 'spinevault.eu/#.test', 'spinevault.eu?.test', 'evil.com\\.test', 'localhost/', 'user@localhost']) expect(isLocalInstance({ SPINE_DOMAIN: d }), d).toBe(false);
  });
});

describe('mail written to a file (SPINE_MAILER=outbox)', () => {
  const base = { SESSION_SECRET: 'a'.repeat(32), PORT: '3000', SPINE_MAILER: 'outbox' };

  it('writes each message as a line its owner alone can read', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'outbox-'));
    const file = path.join(dir, 'mail', 'outbox.jsonl');
    try {
      const mailer = createMailer({ adapter: 'outbox', outbox: file });
      expect(mailer.enabled).toBe(true);
      await mailer.send({ to: 'ana@example.test', subject: 'Your code', text: 'The code is 123456' });
      await mailer.send({ to: 'dev@example.test', subject: 'Second', text: 'two', html: '<p>two</p>' });
      const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map(l => JSON.parse(l));
      expect(lines.map(l => [l.to, l.subject, l.text])).toEqual([['ana@example.test', 'Your code', 'The code is 123456'], ['dev@example.test', 'Second', 'two']]);
      expect(lines[1].html).toBe('<p>two</p>');
      expect(fs.statSync(file).mode & 0o777).toBe(0o600);
      fs.chmodSync(file, 0o644);
      await mailer.send({ to: 'mihai@example.test', subject: 'Third', text: 'three' });
      expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it('does not write through a link to someone else\'s file', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'outbox-'));
    try {
      const target = path.join(dir, 'theirs.txt');
      fs.writeFileSync(target, '');
      fs.symlinkSync(target, path.join(dir, 'outbox.jsonl'));
      await expect(createMailer({ adapter: 'outbox', outbox: path.join(dir, 'outbox.jsonl') }).send({ to: 'a@example.test', subject: 's', text: 'code 1' })).rejects.toThrow();
      expect(fs.readFileSync(target, 'utf8')).toBe('');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it('starts on a test copy, with open sign-up too, and goes to the data directory unless named', () => {
    const config = loadConfig({ ...base, SPINE_DOMAIN: 'localhost:5173', DATA_DIR: '/tmp/spine-data', SPINE_REGISTRATION: 'open' });
    expect(config.mail).toMatchObject({ adapter: 'outbox', outbox: '/tmp/spine-data/outbox.jsonl' });
    expect(loadConfig({ ...base, SPINE_MAIL_OUTBOX: '/tmp/elsewhere.jsonl' }).mail.outbox).toBe('/tmp/elsewhere.jsonl');
  });

  it('refuses to start on a real address, where codes and links would sit in a file', () => {
    expect(() => loadConfig({ ...base, SPINE_DOMAIN: 'spinevault.eu', SPINE_MAIL_OUTBOX: '/tmp/x.jsonl' })).toThrow(ConfigError);
    expect(() => loadConfig({ ...base, SPINE_DOMAIN: 'spinevault.eu', SPINE_MAIL_OUTBOX: '/tmp/x.jsonl' })).toThrow(/for a test copy only/);
  });
});

describe('sandbox-people', () => {
  it('makes the invented people, each with a password printed once, and the dentist with an open practice', async () => {
    process.env.SPINE_DOMAIN = 'localhost:3000';
    const c = io();
    expect(await runCli(['sandbox-people'], c)).toBe(0);
    const rows = c.out_.filter(l => l.includes('\t')).map(l => l.split('\t'));
    expect(rows.map(r => r[1])).toEqual(SANDBOX_PEOPLE.map(p => p.email));
    for (const [, email, password] of rows) {
      const user = await getAccountsStore().users.findByEmail(email);
      expect(user?.email_verified_at).toBeTruthy();
      expect(await verifyPassword(user!.password_hash, password)).toBe(true);
    }
    const dentist = await getAccountsStore().users.findByEmail('dentist@example.test');
    expect(await getAccountsStore().practices.mine(dentist!.id)).toMatchObject({ state: 'open', name: 'Elena Probă' });
  });

  it('leaves the people already there as they are, and does not show a password again', async () => {
    process.env.SPINE_DOMAIN = 'localhost';
    await runCli(['sandbox-people'], io());
    const before = (await getAccountsStore().users.findByEmail('ana@example.test'))!.password_hash;
    const again = io();
    expect(await runCli(['sandbox-people'], again)).toBe(0);
    expect(again.out_.filter(l => l.includes('\t')).every(l => l.endsWith('(already here; password not shown again)'))).toBe(true);
    expect((await getAccountsStore().users.findByEmail('ana@example.test'))!.password_hash).toBe(before);
  });

  it('gives the dentist an open practice when the account was there without one', async () => {
    process.env.SPINE_DOMAIN = 'localhost';
    await createTestUser('dentist@example.test');
    expect(await runCli(['sandbox-people'], io())).toBe(0);
    const dentist = await getAccountsStore().users.findByEmail('dentist@example.test');
    expect((await getAccountsStore().practices.mine(dentist!.id))?.state).toBe('open');
  });

  it('is refused on a database with a real account, whatever the shell\'s address says', async () => {
    delete process.env.SPINE_DOMAIN;
    await createTestUser('someone@example.com');
    const c = io();
    expect(await runCli(['sandbox-people'], c)).toBe(1);
    expect(c.err_.join('\n')).toMatch(/not invented/);
    expect(await getAccountsStore().users.findByEmail('dentist@example.test')).toBeNull();
  });

  it('logs the practice it opens as done from the command line', async () => {
    process.env.SPINE_DOMAIN = 'localhost';
    await runCli(['sandbox-people'], io());
    const dentist = await getAccountsStore().users.findByEmail('dentist@example.test');
    const line = (await getAccountsStore().staff.logPage(20, 0)).find(l => l.subject_id === dentist!.id);
    expect(line).toMatchObject({ kind: 'practice_open', actor_id: null, detail: JSON.stringify({ by: 'command line' }) });
  });

  it('is refused on a real address, since it opens a practice nobody reviewed', async () => {
    process.env.SPINE_DOMAIN = 'spinevault.eu';
    const c = io();
    expect(await runCli(['sandbox-people'], c)).toBe(1);
    expect(c.err_.join('\n')).toMatch(/for a test copy/);
    expect(await getAccountsStore().users.findByEmail('dev@example.test')).toBeNull();
  });
});

describe('open-app', () => {
  const ID = 'AbCdEfGhIjKlMnOpQrStUv';
  const register = async () => {
    const owner = await createTestUser('dev@example.test');
    await getAccountsStore().apps.register(owner.id, { id: ID, name: 'Clinica Exemplu', contact: '', redirect_uris: ['http://localhost:4000/back'], sign_key: 'sk', box_key: 'bk', secret_hash: null }, new Date().toISOString());
  };

  it('opens an app that waits, as the support job would, and says so in the operator\'s log', async () => {
    await register();
    const c = io();
    expect(await runCli(['open-app', ID], c)).toBe(0);
    expect(c.out_[0]).toMatch(/^opened/);
    expect((await getAccountsStore().apps.byId(ID))?.state).toBe('open');
    const log = await getAccountsStore().staff.logPage(10, 0);
    expect(log.find(l => l.subject_id === ID)).toMatchObject({ kind: 'clinic_app_open', actor_id: null, detail: JSON.stringify({ by: 'command line' }) });
    const again = io();
    expect(await runCli(['open-app', ID], again)).toBe(0);
    expect(again.out_[0]).toMatch(/open already/);
  });

  it('does not reopen a declined app, and names an id it does not know', async () => {
    await register();
    await getAccountsStore().apps.decide(ID, 'declined', 'no contact', 'staff', new Date().toISOString());
    const c = io();
    expect(await runCli(['open-app', ID], c)).toBe(1);
    expect((await getAccountsStore().apps.byId(ID))?.state).toBe('declined');
    expect(await runCli(['open-app', 'ZZZZZZZZZZZZZZZZZZZZZZ'], io())).toBe(1);
    expect(await runCli(['open-app', 'short'], io())).toBe(2);
  });
});
