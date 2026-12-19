import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getAccountsStore } from 'spine-core/store/index.js';
import { resetMailer, type Mailer, type MailMessage } from '../mail/index.js';
import { buildTestApp, loginAs } from './helpers/app.js';
import { createTestUser, giveJob } from './helpers/seed.js';
import type { RegisterEntry } from '../practices/register.js';
import { deleteAccount } from '../identity/index.js';
import { objects } from '../objects/index.js';

/**
 * Doctors on Spine through the composed app (SECURITY.md M-60): every practice gives its college certificate and waits for the support job, which
 * reads what the dentists' register said and the flags for the same number or certificate on another account, and opens, declines, or declines as
 * a fraud (kept after the account is deleted, until a person deletes it); a profile is public only when open; a patient connects by the code, never the other way; a doctor who read a link
 * asks once and is never told "no"; a share is addressed only to a connected doctor; and the two sides write sealed messages that the server
 * carries, mailing a new turn with nothing of it. Every name and number is invented.
 */
const ADMIN = 'admin-practices@example.com';
const sealed = (n: number) => `c2VhbGVk${'A'.repeat(20)}${n}`;
const T = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
const keys = (n: number) => ({ kdf_salt: 's', kdf_params: '{}', wrapped_by_master: 'm', wrapped_by_recovery: 'r', public_key: `pk-${n}`, wrapped_private_key: 'w' });
const ENTRY: RegisterEntry = { name: 'MUREȘAN IOANA', number: '40172236', college: 'CMS Cluj', status: 'activ', specialty: '' };

describe('doctors on Spine', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  let sent: MailMessage[] = [];
  const mailer: Mailer = { get enabled() { return true; }, async send(m) { sent.push(m); } };
  let lookups: string[] = [];
  let ioana: string, mihai: string, sofia: string, radu: string, desk: string, mkt: string;
  let ioanaId: string, mihaiId: string, sofiaId: string;
  beforeAll(async () => {
    app = await buildTestApp({
      admin: { admins: () => new Set([ADMIN]), secondStep: false },
      lookUp: async number => { lookups.push(number); return number === ENTRY.number ? ENTRY : null; },
    });
    await createTestUser(ADMIN);
    const emails = ['ioana-dr@example.com', 'mihai-dr@example.com', 'sofia-pt@example.com', 'radu-pt@example.com', 'desk-pr@example.com', 'mkt-pr@example.com'];
    for (const e of emails) await createTestUser(e);
    await giveJob('desk-pr@example.com', { support: true }, false);
    await giveJob('mkt-pr@example.com', { marketing: 'change' }, false);
    [ioana, mihai, sofia, radu, desk, mkt] = await Promise.all(emails.map(e => loginAs(app, e)));
    const s = getAccountsStore();
    [ioanaId, mihaiId, sofiaId] = await Promise.all(emails.slice(0, 3).map(async e => (await s.users.findByEmail(e))!.id));
    let n = 0;
    for (const e of emails) await s.vault.putKeys((await s.users.findByEmail(e))!.id, keys(n++), new Date().toISOString());
    await s.users.setDisplayName(sofiaId, 'Sofia Neagu');
  });
  afterAll(async () => { resetMailer(null); await app.close(); });
  beforeEach(() => { sent = []; lookups = []; resetMailer(mailer); });
  const call = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, cookie: string | null, payload?: unknown) =>
    app.inject({ method, url, headers: cookie ? { cookie } : {}, ...(payload ? { payload: payload as Record<string, unknown> } : {}) });
  const pdf = (n: string) => Buffer.from(`%PDF-1.4\n% invented certificate ${n}\n%%EOF\n`);
  const certify = (cookie: string, bytes: Buffer) => app.inject({ method: 'PUT', url: '/api/practice/certificate', headers: { cookie, 'content-type': 'application/octet-stream' }, payload: bytes });
  const profile = { title: 'Dr.', name: 'Ioana Mureșan', practises: 'Dentist, endodontics', languages: ['Romanian', 'English'], hours: 'Weekdays, usually within a day', places: ['Clinica Albastră, Cluj-Napoca'] };
  let slug = '';

  it('makes a dentist whose register entry matches wait for a person too, with the certificate and what the register said', async () => {
    expect((await call('POST', '/api/practice/register', ioana, { body: 'cmsr', number: '40172236' })).json().code).toBe('no_profile');
    const saved = (await call('PUT', '/api/practice', ioana, profile)).json().practice;
    expect(saved).toMatchObject({ state: 'draft', name: 'Ioana Mureșan', public_key: 'pk-0', certificate: null });
    slug = saved.slug;
    expect(slug).toMatch(/^[a-z0-9]{10}$/);
    // Not public until open.
    expect((await call('GET', `/api/dr/${slug}`, null)).statusCode).toBe(404);
    // No register entry without the certificate, and the certificate is a PDF or a photo by its bytes, whatever it is called.
    expect((await call('POST', '/api/practice/register', ioana, { body: 'cmsr', number: '40172236' })).json().code).toBe('no_certificate');
    expect((await certify(ioana, Buffer.from('<html><script>alert(1)</script></html>'))).json().code).toBe('type');
    expect((await certify(ioana, pdf('ioana'))).json().certificate).toMatchObject({ content_type: 'application/pdf' });
    expect((await call('POST', '/api/practice/register', ioana, { body: 'cmsr', number: '4017' })).json().code).toBe('number');
    const done = (await call('POST', '/api/practice/register', ioana, { body: 'cmsr', number: '40172236' })).json();
    expect(done).toMatchObject({ state: 'review', found: { college: 'CMS Cluj' } });
    expect(lookups).toEqual(['40172236']);
    expect((await call('GET', `/api/dr/${slug}`, null)).statusCode).toBe(404);
    const [waiting] = (await call('GET', '/api/admin/practices', desk)).json().practices;
    expect(waiting).toMatchObject({ user_id: ioanaId, register: { found: { name: 'MUREȘAN IOANA' }, asked: true, same_name: true }, certificate: { content_type: 'application/pdf' }, flags: [] });
    // The support job opens the certificate as a file, never as a page of this site.
    const file = await call('GET', `/api/admin/practices/${ioanaId}/certificate`, desk);
    expect(file.headers['content-disposition']).toMatch(/^attachment/);
    expect(file.headers['content-security-policy']).toContain('sandbox');
    expect(file.rawPayload.toString()).toContain('invented certificate ioana');
    expect((await call('GET', `/api/admin/practices/${ioanaId}/certificate`, sofia)).statusCode).toBe(403);
    expect((await call('POST', `/api/admin/practices/${ioanaId}/decision`, desk, { decision: 'open' })).statusCode).toBe(200);
    const pub = (await call('GET', `/api/dr/${slug}`, null)).json().practice;
    expect(pub).toMatchObject({ name: 'Ioana Mureșan', register: { body: 'cmsr', number: '40172236', link: 'https://cmsr.ro/membri2/' }, public_key: 'pk-0' });
    // What a person on the operator's side reads is not in the public profile.
    expect(pub).not.toHaveProperty('state');
    expect(pub).not.toHaveProperty('register_found');
    expect(pub).not.toHaveProperty('certificate');
    // A name changed after it opened waits for a person again.
    expect((await call('PUT', '/api/practice', ioana, { ...profile, name: 'Someone Famous' })).json().practice.state).toBe('review');
    expect((await call('GET', `/api/dr/${slug}`, null)).statusCode).toBe(404);
    expect((await call('PUT', '/api/practice', ioana, profile)).json().practice.state).toBe('review');
    expect((await call('POST', `/api/admin/practices/${ioanaId}/decision`, desk, { decision: 'open' })).statusCode).toBe(200);
  });

  it('makes a physician, and a dentist the register does not know, wait for the support job, which opens or declines with a reason', async () => {
    await call('PUT', '/api/practice', mihai, { ...profile, name: 'Mihai Stan', practises: 'Cardiologist' });
    await certify(mihai, pdf('mihai'));
    expect((await call('POST', '/api/practice/register', mihai, { body: 'cmr', link: 'https://example.com/fake' })).json().code).toBe('link');
    expect((await call('POST', '/api/practice/register', mihai, { body: 'cmr', link: 'https://regmed.cmr.ro/public/avizari/documente?docTip=aviz&docId=x1' })).json().state).toBe('review');
    expect(lookups).toEqual([]);
    expect((await call('GET', '/api/admin/practices', mkt)).statusCode).toBe(403);
    expect((await call('GET', '/api/admin/practices', sofia)).statusCode).toBe(403);
    const waiting = (await call('GET', '/api/admin/practices', desk)).json().practices;
    expect(waiting).toEqual([expect.objectContaining({ user_id: mihaiId, name: 'Mihai Stan', register: expect.objectContaining({ body: 'cmr', link: expect.stringContaining('regmed.cmr.ro'), asked: false, found: null, same_name: null }) })]);
    expect((await call('POST', `/api/admin/practices/${mihaiId}/decision`, desk, { decision: 'declined' })).statusCode).toBe(400);
    expect((await call('POST', `/api/admin/practices/${mihaiId}/decision`, mkt, { decision: 'open' })).statusCode).toBe(403);
    expect((await call('POST', `/api/admin/practices/${mihaiId}/decision`, desk, { decision: 'declined', note: 'The address opens a certificate under another name.' })).statusCode).toBe(200);
    expect((await call('GET', '/api/practice', mihai)).json().practice).toMatchObject({ state: 'declined', review_note: 'The address opens a certificate under another name.' });
    expect(sent.map(m => m.subject)).toEqual(['Your practice on Spine is not open yet']);
    // Giving the same entry again does not open a declined practice by itself: it waits for a person.
    expect((await call('POST', '/api/practice/register', mihai, { body: 'cmr', link: 'https://regmed.cmr.ro/public/avizari/documente?docTip=aviz&docId=x1' })).json().state).toBe('review');
    // Giving it again waits again; opened, it is public.
    await call('POST', '/api/practice/register', mihai, { body: 'cmr', link: 'https://regmed.cmr.ro/public/avizari/documente?docTip=aviz&docId=x2' });
    expect((await call('POST', `/api/admin/practices/${mihaiId}/decision`, desk, { decision: 'open' })).statusCode).toBe(200);
    expect((await call('GET', '/api/practice', mihai)).json().practice.state).toBe('open');
    const log = (await call('GET', '/api/admin/log', await loginAs(app, ADMIN))).json().lines.map((l: { kind: string }) => l.kind);
    expect(log).toEqual(expect.arrayContaining(['practice_declined', 'practice_open']));
  });

  it('connects a patient by the practice’s code, never one with itself, and lets either side end it', async () => {
    expect((await call('POST', '/api/connections', ioana, { slug, via: 'code' })).json().code).toBe('own');
    const c = (await call('POST', '/api/connections', sofia, { slug, via: 'code' })).json().connection;
    expect(c).toMatchObject({ state: 'open', via: 'code', doctor: { name: 'Ioana Mureșan', public_key: 'pk-0' } });
    const list = (await call('GET', '/api/connections', sofia)).json();
    expect(list.connections.map((x: { id: string }) => x.id)).toEqual([c.id]);
    const patients = (await call('GET', '/api/practice/patients', ioana)).json().patients;
    expect(patients).toEqual([expect.objectContaining({ id: c.id, name: 'Sofia Neagu', public_key: 'pk-2' })]);
    // Nobody else reaches it.
    expect((await call('POST', `/api/connections/${c.id}/end`, radu)).statusCode).toBe(404);
    expect((await call('PUT', `/api/connections/${c.id}/pin`, sofia, { pin: sealed(1) })).statusCode).toBe(200);
    expect((await call('GET', '/api/connections', sofia)).json().connections[0].pin).toBe(sealed(1));
  });

  it('lets a doctor who read a link ask once, mails the patient nothing of who, and never tells a "no"', async () => {
    const s = getAccountsStore();
    const share = 'share-of-radu-000000000001';
    await s.shared.put((await s.users.findByEmail('radu-pt@example.com'))!.id, { id: share, expiresAt: T(48), requireApproval: true, size: 10, blobs: 0, blobBytes: 0 }, new Date().toISOString());
    expect((await call('POST', '/api/practice/asks', radu, { share_id: share, note: 'hi' })).json().code).toBe('no_practice');
    expect((await call('POST', '/api/practice/asks', ioana, { share_id: share, note: 'I read the X-ray you sent.' })).statusCode).toBe(200);
    expect(sent.map(m => [m.to, m.subject])).toEqual([['radu-pt@example.com', 'A doctor asks to connect with you']]);
    expect(JSON.stringify(sent[0])).not.toContain('Mureșan');
    const asks = (await call('GET', '/api/connections', radu)).json().asks;
    expect(asks).toEqual([expect.objectContaining({ note: 'I read the X-ray you sent.', doctor: expect.objectContaining({ name: 'Ioana Mureșan' }) })]);
    expect((await call('POST', `/api/connection-asks/${asks[0].id}/answer`, radu, { answer: 'never' })).statusCode).toBe(200);
    expect((await call('GET', '/api/practice/patients', ioana)).json().asks).toEqual([expect.objectContaining({ share_id: share, state: 'waiting' })]);
    // Asking again from the same link, or another, changes nothing she sees and mails nobody.
    sent = [];
    await call('POST', '/api/practice/asks', ioana, { share_id: share, note: 'again' });
    expect(sent).toEqual([]);
    expect((await call('GET', '/api/connections', radu)).json().asks).toEqual([]);
  });

  it('connects a patient who says yes to an ask', async () => {
    const s = getAccountsStore();
    const share = 'share-of-sofia-0000000001';
    await s.shared.put(sofiaId, { id: share, expiresAt: T(48), requireApproval: true, size: 10, blobs: 0, blobBytes: 0 }, new Date().toISOString());
    await call('POST', '/api/practice/asks', mihai, { share_id: share, note: '' });
    const ask = (await call('GET', '/api/connections', sofia)).json().asks[0];
    // Before the yes, the link's page offers Mihai the ask; after it, not (he is connected with the link's patient).
    expect((await call('GET', `/api/practice/asks/${share}`, mihai)).json()).toEqual({ connected: false });
    const c = (await call('POST', `/api/connection-asks/${ask.id}/answer`, sofia, { answer: 'yes' })).json().connection;
    expect(c).toMatchObject({ via: 'link', doctor: { name: 'Mihai Stan' } });
    expect((await call('GET', `/api/practice/asks/${share}`, mihai)).json()).toEqual({ connected: true });
    // Told only to an open practice, of a live link that is not its own.
    expect((await call('GET', `/api/practice/asks/${share}`, radu)).statusCode).toBe(404);
    expect((await call('GET', `/api/practice/asks/${share}`, sofia)).statusCode).toBe(404);
    expect((await call('GET', '/api/practice/asks/share-nobody-made-000001', mihai)).statusCode).toBe(404);
    expect((await call('GET', `/api/practice/asks/${share}`, null)).statusCode).toBe(401);
  });

  it('addresses a share only to a doctor the patient is connected with, lists it for that doctor, and stops when the link is revoked', async () => {
    const s = getAccountsStore();
    const share = 'share-for-ioana-000000001';
    await s.shared.put(sofiaId, { id: share, expiresAt: T(2), requireApproval: true, size: 10, blobs: 0, blobBytes: 0 }, new Date().toISOString());
    const conn = (await call('GET', '/api/connections', sofia)).json().connections.find((c: { doctor: { name: string } }) => c.doctor.name === 'Ioana Mureșan');
    expect((await call('POST', '/api/practice-grants', radu, { share_id: share, connection: conn.id, wrapped_key: sealed(2), ends_at: T(2) })).statusCode).toBe(404);
    expect((await call('POST', '/api/practice-grants', sofia, { share_id: share, connection: conn.id, wrapped_key: sealed(2), ends_at: T(2) })).statusCode).toBe(200);
    expect((await call('GET', '/api/practice/grants', ioana)).json().grants).toEqual([expect.objectContaining({ share_id: share, wrapped_key: sealed(2), patient: sofiaId })]);
    expect((await call('GET', '/api/practice/grants', mihai)).json().grants).toEqual([]);
    await s.shared.revoke(sofiaId, share, new Date().toISOString());
    expect((await call('GET', '/api/practice/grants', ioana)).json().grants).toEqual([]);
  });

  it('carries sealed messages both ways, mails a new turn without a word of it, and refuses the ended or the stranger', async () => {
    const conn = (await call('GET', '/api/connections', sofia)).json().connections.find((c: { doctor: { name: string } }) => c.doctor.name === 'Ioana Mureșan');
    expect((await call('POST', `/api/connections/${conn.id}/messages`, sofia, { body: 'not sealed!' })).statusCode).toBe(400);
    expect((await call('POST', `/api/connections/${conn.id}/messages`, sofia, { body: sealed(3) })).json().seq).toBe(1);
    expect((await call('POST', `/api/connections/${conn.id}/messages`, sofia, { body: sealed(4) })).json().seq).toBe(2);
    expect(sent.map(m => [m.to, m.subject])).toEqual([['ioana-dr@example.com', 'A patient wrote to you on Spine']]);
    expect(JSON.stringify(sent)).not.toContain(sealed(3));
    const theirs = (await call('GET', `/api/practice/patients`, ioana)).json().patients.find((p: { id: string }) => p.id === conn.id);
    expect(theirs.unread).toBe(true);
    expect((await call('GET', `/api/connections/${conn.id}/messages?after=1`, ioana)).json().messages).toEqual([expect.objectContaining({ seq: 2, mine: false, body: sealed(4) })]);
    await call('POST', `/api/connections/${conn.id}/seen`, ioana);
    expect((await call('GET', `/api/practice/patients`, ioana)).json().patients.find((p: { id: string }) => p.id === conn.id).unread).toBe(false);
    expect((await call('GET', `/api/connections/${conn.id}/messages`, radu)).statusCode).toBe(404);
    expect((await call('POST', `/api/connections/${conn.id}/messages`, radu, { body: sealed(5) })).statusCode).toBe(404);
    expect((await call('POST', `/api/connections/${conn.id}/end`, sofia)).statusCode).toBe(200);
    expect((await call('POST', `/api/connections/${conn.id}/messages`, sofia, { body: sealed(6) })).statusCode).toBe(404);
    // The patient who ended it opens it again, by the code.
    expect((await call('POST', '/api/connections', sofia, { slug, via: 'code' })).json().connection).toMatchObject({ id: conn.id, state: 'open' });
    // One the doctor ended stays ended: the patient cannot open it again by themselves, so a doctor can stop someone who will not stop writing.
    expect((await call('POST', `/api/connections/${conn.id}/end`, ioana)).statusCode).toBe(200);
    expect((await call('POST', '/api/connections', sofia, { slug, via: 'code' })).json().code).toBe('ended_by_doctor');
  });

  it('flags another account with the same number or certificate, and keeps a fraud whole after its account is deleted, until a person deletes it', async () => {
    const s = getAccountsStore();
    await createTestUser('copy-dr@example.com');
    const copy = await loginAs(app, 'copy-dr@example.com');
    const copyId = (await s.users.findByEmail('copy-dr@example.com'))!.id;
    await s.vault.putKeys(copyId, keys(9), new Date().toISOString());
    const theirs = (await call('PUT', '/api/practice', copy, profile)).json().practice;
    await certify(copy, pdf('ioana'));
    await call('POST', '/api/practice/register', copy, { body: 'cmsr', number: '40172236' });
    const flagged = (await call('GET', '/api/admin/practices', desk)).json().practices.find((p: { user_id: string }) => p.user_id === copyId);
    expect(flagged.flags).toEqual([expect.objectContaining({ name: 'Ioana Mureșan', why: ['number', 'certificate'], state: 'open', email: 'ioana-dr@example.com' })]);
    // A patient who connected with it is let go when it is declined as a fraud, and cannot connect again.
    await call('POST', `/api/admin/practices/${copyId}/decision`, desk, { decision: 'open' });
    await call('POST', '/api/connections', radu, { slug: theirs.slug, via: 'code' });
    expect((await call('POST', `/api/admin/practices/${copyId}/decision`, desk, { decision: 'fraud' })).statusCode).toBe(400);
    expect((await call('POST', `/api/admin/practices/${copyId}/decision`, desk, { decision: 'fraud', note: 'Another dentist’s number and certificate.' })).statusCode).toBe(200);
    expect((await call('GET', '/api/connections', radu)).json().connections.find((c: { doctor: { slug: string } }) => c.doctor.slug === theirs.slug)).toMatchObject({ state: 'ended' });
    expect((await call('POST', '/api/connections', radu, { slug: theirs.slug, via: 'code' })).statusCode).toBe(404);
    // Nothing it sends afterwards puts it back before a person: not a new entry, a new certificate or a new name.
    expect((await call('POST', '/api/practice/register', copy, { body: 'other', number: 'Another register 77' })).json().code).toBe('declined');
    expect((await certify(copy, pdf('something new'))).json().code).toBe('declined');
    expect((await call('PUT', '/api/practice', copy, { ...profile, name: 'Someone Else' })).json().practice).toMatchObject({ state: 'declined', final: true });
    expect((await call('GET', '/api/admin/practices', desk)).json().practices.find((p: { user_id: string }) => p.user_id === copyId)).toBeUndefined();
    const key = (await s.practices.certificate(copyId))!.object_key;
    await deleteAccount(copyId);
    expect(await objects().get(key)).not.toBeNull();
    const [kept] = (await call('GET', '/api/admin/practice-frauds', desk)).json().frauds;
    expect(kept).toMatchObject({ name: 'Ioana Mureșan', email: 'copy-dr@example.com', account_gone: true, certificate: true, note: 'Another dentist’s number and certificate.', profile: { name: 'Ioana Mureșan' } });
    expect((await call('GET', `/api/admin/practice-trail/${kept.id}/certificate`, desk)).rawPayload.toString()).toContain('invented certificate ioana');
    // Still flagged on the next account that tries.
    await createTestUser('copy2-dr@example.com');
    const copy2 = await loginAs(app, 'copy2-dr@example.com');
    const copy2Id = (await s.users.findByEmail('copy2-dr@example.com'))!.id;
    await call('PUT', '/api/practice', copy2, profile);
    await certify(copy2, pdf('ioana'));
    await call('POST', '/api/practice/register', copy2, { body: 'cmsr', number: '40172236' });
    const again = (await call('GET', '/api/admin/practices', desk)).json().practices.find((p: { user_id: string }) => p.user_id === copy2Id);
    expect(again.flags.map((f: { state: string }) => f.state).sort()).toEqual(['fraud', 'open']);
    // Deleted at the real doctor's request: the record and its file go.
    expect((await call('DELETE', `/api/admin/practice-frauds/${kept.id}`, mkt)).statusCode).toBe(403);
    expect((await call('DELETE', `/api/admin/practice-frauds/${kept.id}`, desk)).statusCode).toBe(200);
    expect(await objects().get(key)).toBeNull();
    expect((await call('GET', '/api/admin/practice-frauds', desk)).json().frauds).toEqual([]);
    await deleteAccount(copy2Id);
  });

  it('answers a practice that does not exist, or is not open, the same', async () => {
    expect((await call('GET', '/api/dr/zzzzzzzzzz', null)).statusCode).toBe(404);
    expect((await call('GET', '/api/dr/../etc', null)).statusCode).toBe(404);
    expect((await call('POST', '/api/connections', sofia, { slug: 'zzzzzzzzzz', via: 'code' })).statusCode).toBe(404);
    expect(ioanaId).toBeTruthy();
  });

  it('lets nobody with the support job open their own practice (S-153)', async () => {
    await createTestUser('self-pr@example.com');
    await giveJob('self-pr@example.com', { support: true }, false);
    const self = await loginAs(app, 'self-pr@example.com');
    const selfId = (await getAccountsStore().users.findByEmail('self-pr@example.com'))!.id;
    await getAccountsStore().vault.putKeys(selfId, keys(90), new Date().toISOString());
    await call('PUT', '/api/practice', self, { ...profile, name: 'Dana Ilie' });
    await certify(self, pdf('dana'));
    expect((await call('POST', '/api/practice/register', self, { body: 'cmsr', number: '40170000' })).json().state).toBe('review');
    const own = await call('POST', `/api/admin/practices/${selfId}/decision`, self, { decision: 'open' });
    expect([own.statusCode, own.json().code]).toEqual([403, 'own']);
    expect((await call('GET', '/api/practice', self)).json().practice.state).toBe('review');
  });

  it('sends an open practice back to a person for any change of its name as patients read it, or its title (S-154), and asks the register no more than ten times an hour for it (S-155)', async () => {
    const open = async () => expect((await call('POST', `/api/admin/practices/${ioanaId}/decision`, desk, { decision: 'open' })).statusCode).toBe(200);
    if ((await call('GET', '/api/practice', ioana)).json().practice.state !== 'open') await open();
    // Letters of another script added to the name: the folded name is the same, the name patients read is not.
    expect((await call('PUT', '/api/practice', ioana, { ...profile, name: 'Ioana Mureșan\u0435\u0455' })).json().practice.state).toBe('review');
    await call('PUT', '/api/practice', ioana, profile);
    await open();
    expect((await call('PUT', '/api/practice', ioana, { ...profile, title: 'Prof. Dr.' })).json().practice.state).toBe('review');
    // Renamed back and forth, the register is asked ten times in the hour at most.
    lookups = [];
    for (let i = 0; i < 14; i++) await call('PUT', '/api/practice', ioana, { ...profile, name: i % 2 ? 'Ioana Mureșan' : 'Ioana Maria Mureșan' });
    expect(lookups.length).toBeLessThanOrEqual(10);
    await call('PUT', '/api/practice', ioana, profile);
    await open();
  });

  it('answers whether a link’s patient is connected at most sixty times a minute from one address', async () => {
    const ask = () => app.inject({ method: 'GET', url: '/api/practice/asks/share-nobody-made-000002', headers: { cookie: radu, 'x-forwarded-for': '10.7.0.60' } });
    for (let i = 0; i < 60; i++) expect((await ask()).statusCode).toBe(404);
    expect((await ask()).statusCode).toBe(429);
  });
});
