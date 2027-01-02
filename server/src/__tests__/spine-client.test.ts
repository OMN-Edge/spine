import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createHmac, randomBytes } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  backboneCall, deleteFile, listCopies, makeCopy, newCareFile, newClinic, openCopy, openRecord, patientKeyPair, readCopy, recordReader,
  saveCopy, sealCopy, sealRecord, sealedSize, sendPieces, spineApp, studySource, toB64, type AppConfig, type BackboneAt, type SpineApp,
  addMyWay, askCode, beginAs, clinicsOf, deleteMe, heldSecret, holdSecret, memberKey, removeMyWay, signInWithPasskey, signMeOut, myWays, newKeySlot, pageKey, recoveryPair, recoveryProof, signInWithPassword, startCheck, type ClinicPage,
  keyPair, setDropbox, depositPlace, sealDepositHeader, startDeposit, depositState, finishDeposit,
  newRecovery, fileRecoveryBody, rekeyBody, fileStart, invitationText, nextFileVersion, nextVersion, openClinicKeys, openFileKeys, readInvitation, sealClinicKeysTo, sealVersionsTo, startMark,
  beginPatient, openWithPassword, patientWays, patientKeyOf, addPatientWay, removePatientWay, itemKey, openCopyItem, openLargeRecord, sealedSource, setCopyItems, visitItems, type SharedItem,
  type SealedVersion,
} from '@omn-edge/spine-client';
import { resolveDataDir } from 'spine-core/config.js';
import { SoftAuthenticator } from 'spine-core/testing/authenticator.js';
import { buildTestApp, loginAs } from './helpers/app.js';
import { createTestUser, giveJob } from './helpers/seed.js';
import { resetMailer, type MailMessage } from '../mail/index.js';
import { createFilesystemObjects } from '../objects/filesystem.js';
import { createObjects, useObjects } from '../objects/index.js';
import { createAccountKeys } from '../../../web/src/crypto/keys.js';
import { certifiedDropbox, newInbox, openDelivery, openInboxKey, pinAppKey } from '../../../web/src/crypto/inbox.js';
import { sealForApp } from '../../../web/src/crypto/apps.js';
import { sodium, type Sodium } from '../../../web/src/crypto/sodium.js';
import { openStudyChunk, openStudyHeader, STUDY_HEAD } from '../../../web/src/crypto/study.js';

/**
 * The released client package for clinic apps (`@omn-edge/spine-client`, pinned by its release in server/package.json) against Spine, as an app on that release meets it: what the package
 * sends, Spine takes; what the package seals, the person's device opens with its own code (web/src/crypto); what Spine answers, the package reads. A change to a route, a form
 * or a format that would break apps on the release fails here. The guides are the contract: docs/integrations.md and docs/clinic-backbone.md. Names, keys and bytes are invented.
 */
const ADMIN = 'admin-sc@example.com';
const BACK = 'https://clinic-app.example/after-spine';
const FAST = { alg: 'argon2id13' as const, ops: 2, memKiB: 19456 };
const dir = join(tmpdir(), `spine-client-${Date.now()}`);
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));

describe('the client package for clinic apps, against Spine', { timeout: 120_000 }, () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  let sofia = '';
  let mails: MailMessage[] = [];
  let issuer = '';
  let s: Sodium;
  let config: AppConfig;
  let spine: SpineApp;
  let appId = '';

  /** The app's `fetch`, answered by the composed app: what the package sends goes through Spine's real routes. */
  const bridge = (async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input), issuer);
    const body = init.body instanceof Blob ? Buffer.from(await init.body.arrayBuffer())
      : init.body instanceof Uint8Array ? Buffer.from(init.body)
        : init.body instanceof URLSearchParams ? init.body.toString() : (init.body as string | undefined);
    const res = await app.inject({ method: (init.method ?? 'GET') as 'GET', url: url.pathname + url.search, headers: { ...(init.headers as Record<string, string>) }, ...(body !== undefined ? { payload: body } : {}) });
    const headers = new Headers();
    for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(', ') : String(v));
    return new Response(res.statusCode === 204 || res.statusCode === 304 ? null : res.rawPayload, { status: res.statusCode, headers });
  }) as unknown as typeof fetch;

  const call = (method: 'GET' | 'POST' | 'DELETE', url: string, cookie: string | null, payload?: unknown, headers: Record<string, string> = {}) =>
    app.inject({ method, url, headers: { ...(cookie ? { cookie } : {}), ...headers }, ...(payload !== undefined ? { payload: payload as Record<string, unknown> } : {}) });

  /** The person allows the app on Spine's consent page, as their device does, with what the package put in the address: it makes the inbox, pins the app's key and seals the part for the app. */
  const allow = async (cookie: string, unlocked: Awaited<ReturnType<typeof createAccountKeys>>['unlocked'], started: { url: string }, withInbox: boolean) => {
    const q = new URL(started.url).searchParams;
    const scope = q.get('scope')!.split(' ');
    const inbox = withInbox ? await newInbox(unlocked, issuer) : null;
    const sealed = await sealForApp(unlocked, { id: appId, box_key: config.keys.box.public }, { v: 1, at: new Date().toISOString(), client_id: appId, nonce: q.get('nonce'), ...(inbox ? { inbox: inbox.code } : {}) });
    const shown = (await call('GET', `/api/oauth/apps/${appId}?redirect_uri=${encodeURIComponent(BACK)}`, cookie)).json().app?.version ?? 0;
    const res = await call('POST', '/api/oauth/consent', cookie, {
      version: shown, client_id: appId, redirect_uri: BACK, scope, state: q.get('state'), nonce: q.get('nonce'), code_challenge: q.get('code_challenge'), code_challenge_method: q.get('code_challenge_method'), sealed,
      ...(inbox ? { inbox: { id: inbox.id, profile_id: 'profile-1', public_key: inbox.publicKey, sealed_private_key: inbox.sealedPrivateKey, token_hash: inbox.tokenHash, clinic_pin: await pinAppKey(unlocked, inbox.id, config.keys.sign.public) } } : {}),
    });
    expect(res.statusCode, res.body).toBe(200);
    const back = new URL(res.json().redirect);
    expect(back.searchParams.get('state')).toBe(q.get('state'));
    return { code: back.searchParams.get('code')!, inbox };
  };

  /** Someone of a clinic begins in the app's page, with the code from their mail and a password, and has a key for one clinic; their secret and password stay in the page. */
  const PASSWORD = 'o parolă inventată pentru probe';
  const beginStaff = async (email: string, name: string, again = false) => {
    const page: ClinicPage = { url: issuer, clientId: appId, fetch: bridge }, key = await pageKey();
    const codeId = await askCode(page, key, email, 'ro');
    const code = /\b(\d{6})\b/.exec(mails.at(-1)!.subject)![1]!;
    const me = await beginAs(s, page, key, { codeId, code, email, name, way: { kind: 'password', password: PASSWORD }, language: 'ro', nonce: 'nonce-of-the-app', again });
    const slot = newKeySlot(s);
    return { page, key, me, mine: { slot, keys: memberKey(s, appId, me.secret, slot) }, at: { server: issuer, session: me.session, key, fetch: bridge } satisfies BackboneAt };
  };

  beforeAll(async () => {
    mkdirSync(dir, { recursive: true });
    process.env.DATA_DIR = dir;
    useObjects(() => createFilesystemObjects(() => resolveDataDir()));
    // The app's libsodium: the same build the person's device loads.
    s = await sodium();
    app = await buildTestApp({ admin: { admins: () => new Set([ADMIN]), secondStep: false } });
    for (const e of [ADMIN, 'dev-sc@example.com', 'sofia-sc@example.com', 'desk-sc@example.com']) await createTestUser(e);
    await giveJob('desk-sc@example.com', { support: true }, false);
    const [dev, desk] = await Promise.all(['dev-sc@example.com', 'desk-sc@example.com'].map(e => loginAs(app, e)));
    sofia = await loginAs(app, 'sofia-sc@example.com');
    resetMailer({ enabled: true, async send(m) { mails.push(m); } });
    issuer = (await call('GET', '/.well-known/openid-configuration', null)).json().issuer;
    const sign = s.crypto_sign_keypair(), box = s.crypto_box_keypair();
    const keys = { sign: { public: toB64(s, sign.publicKey), private: toB64(s, sign.privateKey) }, box: { public: toB64(s, box.publicKey), private: toB64(s, box.privateKey) } };
    const made = (await call('POST', '/api/clinic-apps', dev, { name: 'Clinica Exemplu', contact: 'dev@example.com', redirect_uris: [BACK], sign_key: keys.sign.public, box_key: keys.box.public })).json();
    appId = made.app.id;
    expect((await call('POST', `/api/admin/clinic-apps/${appId}/decision`, desk, { decision: 'open' })).statusCode).toBe(200);
    config = { url: issuer, clientId: appId, redirectUri: BACK, name: 'Clinica Exemplu', keys, sodium: s, fetch: bridge };
    spine = spineApp(config);
  });
  afterAll(async () => { resetMailer(); useObjects(() => createObjects()); await app.close(); rmSync(dir, { recursive: true, force: true }); });

  let person: Awaited<ReturnType<typeof createAccountKeys>>['unlocked'];
  let inbox: NonNullable<Awaited<ReturnType<typeof allow>>['inbox']>;
  let sub = '';
  let inboxCode: { inbox: string; key: string; token: string };

  it('signs a person in: PKCE, an ID token checked with the key Spine publishes, and the inbox their device sealed to the app', async () => {
    person = (await createAccountKeys('a long enough master password', FAST)).unlocked;
    const started = await spine.start({ scope: ['openid', 'email', 'visits'] });
    expect(started.url.startsWith(`${issuer}/`)).toBe(true);
    const allowed = await allow(sofia, person, started, true);
    inbox = allowed.inbox!;
    const signed = await spine.finish(allowed.code, started.verifier, started.nonce);
    expect(signed.email).toEqual({ address: 'sofia-sc@example.com', verified: expect.any(Boolean) });
    expect(signed.scope).toEqual(['openid', 'email', 'visits']);
    expect(signed.sealed?.inbox).toEqual(inbox.code);
    sub = signed.sub;
    inboxCode = { inbox: inbox.code.inbox, key: inbox.code.key, token: inbox.code.token };
    expect(await spine.inboxOpen(inboxCode)).toBe(true);
    // A code is good once.
    await expect(spine.finish(allowed.code, started.verifier, started.nonce)).rejects.toThrow(/token/);
  });

  it('sends a visit the person\'s device opens as the app\'s, and reads in the feed that it was taken', async () => {
    const sent = await spine.sendVisit(inboxCode, { date: '2026-12-01', title: 'Control', note: 'Totul în regulă', files: [{ name: 'plan.pdf', type: 'application/pdf', data: new Uint8Array([37, 80, 68, 70]) }] });
    const waiting = (await call('GET', `/api/inboxes/${inbox.id}/deliveries`, sofia)).json().deliveries as Array<{ id: string; body: string }>;
    expect(waiting.map(d => d.id)).toEqual([sent.id]);
    const listed = (await call('GET', '/api/inboxes', sofia)).json().inboxes.find((i: { id: string }) => i.id === inbox.id);
    const privateKey = (await openInboxKey(person, inbox.id, inbox.sealedPrivateKey))!;
    const opened = await openDelivery(person, listed, privateKey, waiting[0]!.body);
    if (!opened.ok) throw new Error(`the device refused it: ${opened.why}`);
    expect(opened.envelope).toMatchObject({ kind: 'visit', clinic: { name: 'Clinica Exemplu', sign_key: config.keys.sign.public }, visit: { title: 'Control', files: [{ name: 'plan.pdf', type: 'application/pdf' }] } });
    expect((await call('DELETE', `/api/inboxes/${inbox.id}/deliveries/${sent.id}`, sofia)).statusCode).toBe(200);
    // The feed holds back events younger than two seconds.
    await wait(2_100);
    const feed = await spine.events();
    expect(feed.events).toEqual([expect.objectContaining({ kind: 'taken', sub, inbox: inbox.id, delivery: sent.id })]);
    expect((await spine.events(feed.next)).events).toEqual([]);
  });

  it('sends a large file as a study in pieces, which the device opens chunk by chunk, and the hash the visit names is the hash of what Spine holds', async () => {
    const content = new Uint8Array(5 * 1024 * 1024 + 123).map((_, i) => (i * 7) % 251);
    const blob = new Blob([content]);
    const started = await spine.startStudy(inboxCode, sealedSize(blob.size), 'study-one-key', 'https://clinic-app.example');
    const study = studySource(s, blob, { inbox: inbox.id, study: started.id, name: 'tomografie.zip', type: 'application/zip' });
    expect(study.source.size).toBe(sealedSize(blob.size));
    await sendPieces(started.upload, study.source, { fetch: bridge, pieceBytes: 1024 * 1024, received: async () => (await spine.studyState(inboxCode, started.id)).received });
    await spine.finishStudy(inboxCode, started.id);
    expect(await spine.studyState(inboxCode, started.id)).toMatchObject({ received: study.source.size });
    // The person's device reads what Spine holds, opens the header against the study the visit names, then a chunk.
    const object = await call('GET', `/api/inboxes/${inbox.id}/studies/${started.id}/object`, sofia);
    expect(object.statusCode).toBe(200);
    const held = new Uint8Array(object.rawPayload);
    expect(toB64(s, s.crypto_generichash(32, held, null))).toBe(toB64(s, study.hash()!));
    const head = await openStudyHeader(held.subarray(0, STUDY_HEAD), toB64(s, study.key), { inbox: inbox.id, study: started.id, size: blob.size, chunks: study.chunks, sealed: study.source.size });
    if (!head.ok) throw new Error(`the device refused the header: ${head.why}`);
    expect(head.header).toMatchObject({ name: 'tomografie.zip', type: 'application/zip', size: blob.size });
    const first = await openStudyChunk(head, 0, held.subarray(STUDY_HEAD, STUDY_HEAD + 4 * 1024 * 1024 + 16));
    expect(first).toEqual(content.subarray(0, 4 * 1024 * 1024));
  });

  let at: BackboneAt;
  let owner: Awaited<ReturnType<typeof beginStaff>>;
  let clinicId = '', ownerId = '';
  let clinic: ReturnType<typeof newClinic>;
  /** The printed recovery key as it is now. */
  let paper: Uint8Array;

  it('opens a clinic\'s area for a person of the clinic, and keeps a record the package seals, read back in parts and opened', async () => {
    // The person's page, never the app's server: the app's server will not even start it.
    await expect(spine.start({ scope: ['openid', 'clinic'] })).rejects.toThrow(/page/);
    const ana = owner = await beginStaff('ana-sc@cabinet.example', 'Ana Exemplu');
    // The app's server is handed the ID token alone, and checks it: it names the person's clinics of this app (none yet).
    const staffClaims = await spine.checkIdToken(ana.me.idToken, 'nonce-of-the-app');
    expect(clinicsOf(staffClaims)).toEqual([]);
    at = ana.at;
    clinic = newClinic(s, 'Cabinet Exemplu', ana.mine);
    const made = await backboneCall<{ clinic: { id: string }; member: { id: string } }>(at, 'POST', '/clinics', clinic.body);
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    const id = clinicId = made.body.clinic.id;
    // The id the device worked out before it asked, which its marks name.
    expect(id).toBe(clinic.clinic);
    ownerId = made.body.member.id;
    // With its own key, the app's server reads who works there, by the identifier its ID token gave.
    expect(await spine.members(id)).toEqual([expect.objectContaining({ member: ownerId, sub: staffClaims.sub, role: 'owner' })]);
    const sealed = sealRecord(s, clinic.k, id, 'desk-file-1', { note: 'Programare joi' });
    const kept = await backboneCall<{ record: { id: string } }>(at, 'POST', `/clinics/${id}/files/desk-file-1/records`, sealed, { 'x-key-version': '1', 'idempotency-key': 'record-one' });
    expect(kept.status, JSON.stringify(kept.body)).toBe(200);
    const reader = recordReader(at, id, kept.body.record.id);
    const bytes = new Uint8Array([...await reader.read(0, 9), ...await reader.read(10, sealed.length - 1)]);
    expect(reader.version()).toBe(1);
    expect(openRecord<{ note: string }>(s, clinic.k, id, 'desk-file-1', bytes)?.note).toBe('Programare joi');
  });

  it('opens a drop-box session for the clinic from the app\'s server, naming no patient, which reads that clinic\'s drop box alone', async () => {
    const { session } = await spine.depositSession(clinicId);
    const box = await call('GET', `/api/backbone/deposits/clinics/${clinicId}`, null, undefined, { authorization: `Bearer ${session}` });
    expect(box.statusCode, box.body).toBe(200);
    expect(box.json().clinic.id).toBe(clinicId);
    await expect(spine.depositSession('no-such-clinic')).rejects.toMatchObject({ status: 404 });
  });

  it('sets the drop box with the app\'s certificate of its key, and sends a deposit to it that is followed by its own secret', async () => {
    // The owner's page makes the key pair; the app's server vouches for it; the page sends both (docs/clinic-backbone.md, "The drop box's keys").
    const dropbox = keyPair(s);
    const certificate = spine.dropboxCertificate(clinicId, 1, dropbox.publicKey);
    const set = await setDropbox(s, at, clinicId, 1, dropbox, [{ id: ownerId, public_key: clinic.me.publicKey }], { [ownerId]: clinic.me.publicKey }, certificate);
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    const unvouched = await setDropbox(s, at, clinicId, 2, keyPair(s), [{ id: ownerId, public_key: clinic.me.publicKey }], { [ownerId]: clinic.me.publicKey }, certificate);
    expect([unvouched.status, unvouched.body.code]).toEqual([400, 'certificate']);
    // A patient's device checks the same certificate with the app's key it pinned, before it seals a link's address to the key.
    expect(await certifiedDropbox(config.keys.sign.public, { app: appId, clinic: clinicId }, { version: 1, public_key: dropbox.publicKey, certificate })).not.toBeNull();
    // The app's page, for its patient: the key only once the app's own key checked it, the header sealed to it, and the deposit followed by its secret.
    const dat = { server: issuer, session: (await spine.depositSession(clinicId)).session, fetch: bridge };
    const place = await depositPlace(s, dat, clinicId, { clientId: appId, signKey: config.keys.sign.public });
    expect(place.why).toBeNull();
    const header = sealDepositHeader(s, place.dropbox!, { name: 'trimitere.pdf', type: 'application/pdf', size: 3000, chunks: 1, key: s.randombytes_buf(32), record: 'record-of-the-browser-1', patient: 'patient-0042' });
    const sealedBytes = s.randombytes_buf(3000);
    const started = await startDeposit(dat, clinicId, { size: sealedBytes.length, header, dropboxVersion: place.dropbox!.version }, 'deposit-one');
    await sendPieces(started.upload, new Blob([sealedBytes]), { fetch: bridge });
    // A later drop-box session of the clinic follows it with the secret; without it, the deposit is not there.
    const later = { ...dat, session: (await spine.depositSession(clinicId)).session };
    await expect(depositState(later, started.deposit.id, 'not-its-secret-at-all')).rejects.toMatchObject({ status: 404 });
    expect((await finishDeposit(later, started.deposit.id, started.secret)).state).toBe('pending');
    expect((await depositState(dat, started.deposit.id, started.secret)).state).toBe('pending');
    const waiting = await backboneCall<{ deposits: Array<{ id: string; header: string }> }>(at, 'GET', `/clinics/${clinicId}/deposits`);
    const mine = waiting.body.deposits.find(d => d.id === started.deposit.id)!;
    expect(JSON.parse(s.to_string(s.crypto_box_seal_open(s.from_base64(mine.header, s.base64_variants.URLSAFE_NO_PADDING), s.from_base64(dropbox.publicKey, s.base64_variants.URLSAFE_NO_PADDING), s.from_base64(dropbox.privateKey, s.base64_variants.URLSAFE_NO_PADDING))))).toMatchObject({ name: 'trimitere.pdf', patient: 'patient-0042' });
  });

  it('seals a patient\'s copy of a care file to the key their device made, and the app\'s page opens it with no session until the file is deleted', async () => {
    // The seed the patient's device sealed to the app's page at sign-in (docs/clinic-backbone.md, step 10): the page holds it, the app's server never does.
    const patient = patientKeyPair(s, s.randombytes_buf(32));
    // The care team writes the patient's copy, sealed to the public half the app gave them.
    const care = newCareFile(s, [ownerId], [{ id: ownerId, public_key: clinic.me.publicKey }], { [ownerId]: clinic.me.publicKey }, { publicKey: clinic.recovery.publicKey, kept: clinic.recovery.publicKey });
    const filed = await backboneCall<{ file: { file_id: string } }>(at, 'POST', `/clinics/${clinicId}/files`, care.body);
    expect(filed.status, JSON.stringify(filed.body)).toBe(200);
    const file = filed.body.file.file_id;
    const made = await makeCopy(at, clinicId, file, sealCopy(s, patient.publicKey, { clinic: clinicId, file }, { chart: 'Control, nothing to do' }), 'copy-one');
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    const copy = made.body.copy.id;
    const place = { clinic: clinicId, file, copy };
    const reader = { server: issuer, fetch: bridge };
    expect(openCopy<{ chart: string }>(s, patient, place, (await readCopy(reader, copy)).bytes)?.chart).toBe('Control, nothing to do');
    // The next version names the copy, and is taken over the version it replaces only.
    const saved = await saveCopy(at, clinicId, file, copy, made.body.copy.version_id, sealCopy(s, patient.publicKey, place, { chart: 'Filling, tooth 26' }));
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect((await saveCopy(at, clinicId, file, copy, made.body.copy.version_id, sealCopy(s, patient.publicKey, place, { chart: 'lost' }))).body.code).toBe('changed');
    const now = await readCopy(reader, copy);
    expect(now.version).toBe(saved.body.copy.version_id);
    expect(openCopy<{ chart: string }>(s, patient, place, now.bytes)?.chart).toBe('Filling, tooth 26');
    expect((await listCopies(at, clinicId, file)).body.copies.map(c => c.id)).toEqual([copy]);
    // Deleting the file ends its copies: the patient's id reads nothing, and a late write answers deleted.
    const gone = await deleteFile(at, clinicId, file);
    expect(gone.status, JSON.stringify(gone.body)).toBe(200);
    await expect(readCopy(reader, copy)).rejects.toMatchObject({ status: 404 });
    expect((await makeCopy(at, clinicId, file, sealCopy(s, patient.publicKey, { clinic: clinicId, file }, { chart: 'late' }))).body.code).toBe('deleted');
  });

  it('gives a patient with no Spine account their copy and the visit\'s X-ray, with a password alone, from any browser, and nothing the clinic held back', async () => {
    // The app signs its patient in as it does; its server opens the session, and the page makes the key. Spine is told no name, and never the public key.
    const visit = await spine.patientSession();
    expect(visit.version).toBe(0);
    const pageOf = (x: { patient: string; session: string }) => ({ url: issuer, clientId: appId, patient: x.patient, session: x.session, fetch: bridge });
    const maria = await beginPatient(s, pageOf(visit), { kind: 'password', password: PASSWORD }, 'maria');
    // The care team files an X-ray and a note in pieces, each under a key of its own.
    const me = { id: ownerId, public_key: clinic.me.publicKey }, checked = { [ownerId]: clinic.me.publicKey };
    const care = newCareFile(s, [ownerId], [me], checked, { publicKey: clinic.recovery.publicKey, kept: clinic.recovery.publicKey });
    const file = (await backboneCall<{ file: { file_id: string } }>(at, 'POST', `/clinics/${clinicId}/files`, care.body)).body.file.file_id;
    const send = async (content: Uint8Array<ArrayBuffer>, name: string, type: string) => {
      const size = sealedSize(content.length);
      const up = (await backboneCall<{ upload: { id: string; record_id: string } & Parameters<typeof sendPieces>[0] }>(at, 'POST', `/clinics/${clinicId}/files/${file}/uploads`, { size, key_version: 1 })).body.upload;
      await sendPieces(up, sealedSource(s, itemKey(s, care.f, up.record_id), s.randombytes_buf(16), new Blob([content]), { clinic: clinicId, file, record: up.record_id, name, type }), { fetch: bridge });
      const done = await backboneCall<{ record: { id: string } }>(at, 'POST', `/clinics/${clinicId}/uploads/${up.id}/finish`);
      expect(done.status, JSON.stringify(done.body)).toBe(200);
      return { record: up.record_id, version: 1, name, type };
    };
    const xray = new Uint8Array(randomBytes(5_000_000)), attached = [await send(xray, 'panoramic.dcm', 'application/dicom'), { ...await send(new Uint8Array(randomBytes(40)), 'note.pdf', 'application/pdf'), held: true }];
    const items = visitItems(s, attached, v => (v === 1 ? care.f : undefined));
    const made = await makeCopy(at, clinicId, file, sealCopy(s, maria.keys.publicKey, { clinic: clinicId, file }, { chart: 'Control', items }));
    const copy = made.body.copy.id, place = { clinic: clinicId, file, copy };
    expect((await setCopyItems(at, clinicId, file, copy, items.map(i => i.record), 0)).body).toEqual({ records: [attached[0]!.record], items_version: 1 });
    expect((await listCopies(at, clinicId, file)).body.copies).toEqual([expect.objectContaining({ id: copy, records: [attached[0]!.record], items_version: 1 })]);
    // Another day, another browser: a new session from the app's server, the password, and the same key.
    const again = pageOf(await spine.patientSession(visit.patient));
    expect(await patientWays(again)).toMatchObject({ version: 1, ways: [{ kind: 'password' }] });
    await expect(openWithPassword(s, again, 'not the password')).rejects.toMatchObject({ code: 'password' });
    const back = await openWithPassword(s, again, PASSWORD);
    expect(back.keys).toEqual(maria.keys);
    const reader = { server: issuer, fetch: bridge }, body = openCopy<{ chart: string; items: SharedItem[] }>(s, back.keys, place, (await readCopy(reader, copy)).bytes)!;
    expect([body.chart, body.items.map(i => i.name)]).toEqual(['Control', ['panoramic.dcm']]);
    const shown = (await openCopyItem(s, reader, place, body.items[0]!))!;
    expect(Buffer.from(await shown.read(0, shown.header.size)).equals(Buffer.from(xray))).toBe(true);
    // What was held back is neither named nor given; the clinic's own people open both.
    expect(await openCopyItem(s, reader, place, { record: attached[1]!.record, key: toB64(s, itemKey(s, care.f, attached[1]!.record)) })).toBeNull();
    for (const a of attached) expect((await openLargeRecord(s, at, clinicId, file, a.record, () => care.f))?.header.name).toBe(a.name);
    // A new password in place of the old opens the same key; every way lost, a new key opens nothing sealed before.
    await addPatientWay(s, again, back, { kind: 'password', password: 'another long password' }, 'maria');
    await expect(openWithPassword(s, again, PASSWORD)).rejects.toMatchObject({ code: 'password' });
    expect((await openWithPassword(s, again, 'another long password')).keys).toEqual(maria.keys);
    await expect(removePatientWay(again, (await patientWays(again)).ways[0]!.id)).rejects.toMatchObject({ code: 'last' });
    const fresh = await beginPatient(s, again, { kind: 'password', password: PASSWORD }, 'maria', 1);
    expect([fresh.version, openCopy(s, fresh.keys, place, (await readCopy(reader, copy)).bytes)]).toEqual([2, null]);
    expect([await spine.forgetPatient(visit.patient), await spine.forgetPatient(visit.patient)]).toEqual([true, false]);
  });

  it('invites a colleague with the check code, gives them every version, and opens only versions the clinic\'s people made', async () => {
    interface View { clinic: { key_version: number }; me: { start_mark: string }; keys: SealedVersion[]; recovery: SealedVersion[]; recovery_mark: string; missing: string[]; members: Array<{ id: string; public_key: string }> }
    const read = async (as: BackboneAt) => (await backboneCall<View>(as, 'GET', `/clinics/${clinicId}`)).body;
    const colleague = await beginStaff('coleg-sc@cabinet.example', 'Coleg Exemplu');
    const theirs = colleague.at;

    // The invitation as it is handed over: Spine's code and the check code, which stays on the colleague's device.
    const { code } = (await backboneCall<{ code: string }>(at, 'POST', `/clinics/${clinicId}/invites`, { role: 'doctor' })).body;
    const handed = readInvitation(invitationText(code, clinic.check))!;
    const me = colleague.mine.keys;
    const joined = await backboneCall<{ me: { id: string } }>(theirs, 'POST', '/invites/accept', { code: handed.code, public_key: me.publicKey, key_slot: colleague.mine.slot, start_mark: startMark(s, me, handed.check) });
    expect(joined.status, JSON.stringify(joined.body)).toBe(200);
    const id = joined.body.me.id;
    const checked = { [ownerId]: clinic.me.publicKey, [id]: me.publicKey };

    // A second version while the colleague still waits for the first: they hold the latest and are said to lack one, until every version is given.
    const before = await read(at);
    expect(before.missing).toEqual([id]);
    const held = openClinicKeys(s, clinicId, clinic.me, before.keys, before.clinic.key_version, before.me.start_mark);
    const v2 = nextVersion(s, clinicId, 2, held.latest!, before.members, checked, { publicKey: clinic.recovery.publicKey, kept: clinic.recovery.publicKey });
    const rotated = await backboneCall(at, 'POST', `/clinics/${clinicId}/keys`, v2.body);
    expect(rotated.status, JSON.stringify(rotated.body)).toBe(200);
    const early = await read(theirs);
    expect(openClinicKeys(s, clinicId, me, early.keys, 2, early.me.start_mark).problem).toEqual({ why: 'missing', version: 1 });
    const mine = await read(at);
    expect(mine.missing).toEqual([id]);
    const opened = openClinicKeys(s, clinicId, clinic.me, mine.keys, 2, mine.me.start_mark);
    expect(opened.latest).toEqual({ version: 2, key: v2.k });
    const answers = [];
    for (const body of sealClinicKeysTo(s, opened.keys, { id, public_key: me.publicKey }, checked)) answers.push((await backboneCall<{ code?: string }>(at, 'PUT', `/clinics/${clinicId}/members/${id}/keys`, body)).status);
    expect(answers).toEqual([200, 409]);
    const now = await read(theirs);
    expect(openClinicKeys(s, clinicId, me, now.keys, now.clinic.key_version, now.me.start_mark).latest).toEqual({ version: 2, key: v2.k });
    // The printed key alone, on a new device of the owner's.
    expect(openClinicKeys(s, clinicId, clinic.recovery, mine.recovery, 2, mine.recovery_mark).latest?.key).toEqual(v2.k);

    // What a Spine that lied would do: its own key sealed to the colleague as the latest version. Their device writes nothing under it.
    const made = keyPair(s).privateKey;
    const forged = now.keys.map(k => (k.version === 2 ? { ...k, wrapped: s.to_base64(s.crypto_box_seal(s.from_base64(made, s.base64_variants.URLSAFE_NO_PADDING), s.from_base64(me.publicKey, s.base64_variants.URLSAFE_NO_PADDING)), s.base64_variants.URLSAFE_NO_PADDING) } : k));
    expect(openClinicKeys(s, clinicId, me, forged, 2, now.me.start_mark)).toMatchObject({ latest: null, problem: { why: 'link', version: 2 } });

    // A care file, the same: its start kept in the app's own record, its next version tied to the first, and every version given to whoever joins it.
    const care = newCareFile(s, [ownerId], [{ id: ownerId, public_key: clinic.me.publicKey }], checked, { publicKey: clinic.recovery.publicKey, kept: clinic.recovery.publicKey });
    const file = (await backboneCall<{ file: { file_id: string } }>(at, 'POST', `/clinics/${clinicId}/files`, care.body)).body.file.file_id;
    const start = fileStart(s, clinicId, file, care.f);
    const next = nextFileVersion(s, { clinic: clinicId, file }, 2, { version: 1, key: care.f }, [{ id: ownerId, public_key: clinic.me.publicKey }], checked, { publicKey: clinic.recovery.publicKey, kept: clinic.recovery.publicKey });
    expect((await backboneCall(at, 'POST', `/clinics/${clinicId}/files/${file}/keys`, next.body)).status).toBe(200);
    const fileOf = async (as: BackboneAt) => (await backboneCall<{ file: { key_version: number }; keys: SealedVersion[]; missing: string[] }>(as, 'GET', `/clinics/${clinicId}/files/${file}`)).body;
    const ours = openFileKeys(s, { clinic: clinicId, file }, clinic.me, (await fileOf(at)).keys, 2, start);
    expect(ours.latest).toEqual({ version: 2, key: next.f });
    const shared = await backboneCall(at, 'PUT', `/clinics/${clinicId}/files/${file}/members/${id}`, sealVersionsTo(s, ours.keys, { id, public_key: me.publicKey }, checked));
    expect(shared.status, JSON.stringify(shared.body)).toBe(200);
    const seen = await fileOf(theirs);
    expect(seen.missing).toEqual([]);
    expect(openFileKeys(s, { clinic: clinicId, file }, me, seen.keys, seen.file.key_version, start).latest?.key).toEqual(next.f);
  });

  it('goes on after a version that does not hold: nobody is asked for it, and every body the package makes of the others is taken', async () => {
    interface View { clinic: { key_version: number }; me: { start_mark: string }; keys: SealedVersion[]; missing: string[]; members: Array<{ id: string; public_key: string }> }
    const read = async () => (await backboneCall<View>(at, 'GET', `/clinics/${clinicId}`)).body;
    const paper = { publicKey: clinic.recovery.publicKey, kept: clinic.recovery.publicKey };
    const { members } = await read();
    const checked = Object.fromEntries(members.map(m => [m.id, m.public_key]));
    const held = async () => { const v = await read(); return openClinicKeys(s, clinicId, clinic.me, v.keys, v.clinic.key_version, v.me.start_mark); };
    const two = (await held()).latest!;
    const bad = nextVersion(s, clinicId, 3, two, members, checked, paper).body;
    expect((await backboneCall(at, 'POST', `/clinics/${clinicId}/keys`, { ...bad, link: { follows: 2, proof: toB64(s, s.randombytes_buf(32)) } })).status).toBe(200);
    expect((await held()).problem).toEqual({ why: 'link', version: 3 });
    expect((await backboneCall(at, 'POST', `/clinics/${clinicId}/keys`, nextVersion(s, clinicId, 4, two, members, checked, paper).body)).status).toBe(200);
    const after = await held();
    expect([after.latest?.version, [...after.keys.keys()]]).toEqual([4, [1, 2, 4]]);

    // A care file the same, then given to the colleague with the versions that hold.
    const openers = members.filter(m => m.id === ownerId), other = members.find(m => m.id !== ownerId)!;
    const care = newCareFile(s, [ownerId], openers, checked, paper);
    const file = (await backboneCall<{ file: { file_id: string } }>(at, 'POST', `/clinics/${clinicId}/files`, care.body)).body.file.file_id;
    const first = { version: 1, key: care.f }, place = { clinic: clinicId, file };
    const forged = nextFileVersion(s, place, 2, first, openers, checked, paper).body;
    expect((await backboneCall(at, 'POST', `/clinics/${clinicId}/files/${file}/keys`, { ...forged, link: { follows: 1, proof: toB64(s, s.randombytes_buf(32)) } })).status).toBe(200);
    expect((await backboneCall(at, 'POST', `/clinics/${clinicId}/files/${file}/keys`, nextFileVersion(s, place, 3, first, openers, checked, paper).body)).status).toBe(200);
    const view = (await backboneCall<{ keys: SealedVersion[] }>(at, 'GET', `/clinics/${clinicId}/files/${file}`)).body;
    const ours = openFileKeys(s, place, clinic.me, view.keys, 3, fileStart(s, clinicId, file, care.f));
    expect([...ours.keys.keys()]).toEqual([1, 3]);
    const given = await backboneCall(at, 'PUT', `/clinics/${clinicId}/files/${file}/members/${other.id}`, sealVersionsTo(s, ours.keys, other, checked));
    expect(given.status, JSON.stringify(given.body)).toBe(200);
    expect((await backboneCall<{ missing: string[] }>(at, 'GET', `/clinics/${clinicId}/files/${file}`)).body.missing).toEqual([]);
  });

  it('replaces the printed recovery key, seals a care file to the new one and gives the owner a new key pair, with the bodies the package makes', async () => {
    const versions = async () => {
      const view = (await backboneCall<{ clinic: { key_version: number }; me: { start_mark: string }; keys: SealedVersion[] }>(at, 'GET', `/clinics/${clinicId}`)).body;
      return [...openClinicKeys(s, clinicId, clinic.me, view.keys, view.clinic.key_version, view.me.start_mark).keys].map(([version, k]) => ({ version, k }));
    };
    const fresh = newRecovery(s, clinic.check, await versions());
    const replaced = await backboneCall<{ recovery_set: number }>(at, 'PUT', `/clinics/${clinicId}/recovery`, fresh.body);
    expect(replaced.status, JSON.stringify(replaced.body)).toBe(200);
    expect(replaced.body.recovery_set).toBe(2);
    // A care file sealed to the old paper, or not saying which, is refused; one sealed to the new, saying so, is kept.
    const stale = newCareFile(s, [ownerId], [{ id: ownerId, public_key: clinic.me.publicKey }], { [ownerId]: clinic.me.publicKey }, { publicKey: clinic.recovery.publicKey, kept: clinic.recovery.publicKey });
    expect((await backboneCall<{ code: string }>(at, 'POST', `/clinics/${clinicId}/files`, stale.body)).body.code).toBe('recovery_changed');
    const care = newCareFile(s, [ownerId], [{ id: ownerId, public_key: clinic.me.publicKey }], { [ownerId]: clinic.me.publicKey }, { publicKey: fresh.recovery.publicKey, kept: fresh.recovery.publicKey, set: 2 });
    const filed = await backboneCall<{ file: { file_id: string } }>(at, 'POST', `/clinics/${clinicId}/files`, care.body);
    expect(filed.status, JSON.stringify(filed.body)).toBe(200);
    const file = filed.body.file.file_id;
    expect((await backboneCall(at, 'PUT', `/clinics/${clinicId}/files/${file}/recovery`, fileRecoveryBody(s, [{ version: 1, f: care.f }], { publicKey: fresh.recovery.publicKey, kept: fresh.recovery.publicKey, set: 2 }))).status).toBe(200);
    // The owner's new key pair, from the same secret under a new label: the clinic's key and the care file's sealed to it.
    const slot = newKeySlot(s), me = memberKey(s, appId, owner.me.secret, slot);
    const rekeyed = await backboneCall(at, 'PUT', `/clinics/${clinicId}/me/key`, rekeyBody(s, me, clinic.check, await versions(), [{ fileId: file, keys: [{ version: 1, f: care.f }] }], slot));
    expect(rekeyed.status, JSON.stringify(rekeyed.body)).toBe(200);
    paper = fresh.r;
  });

  it('opens the clinic on another browser from the password alone with the mailed code, the key made again from the label Spine keeps', async () => {
    interface View { me: { public_key: string; key_slot: string; start_mark: string }; clinic: { key_version: number }; keys: SealedVersion[] }
    const page = owner.page, key = await pageKey(), email = 'ana-sc@cabinet.example';
    const needed = await signInWithPassword(s, page, key, { email, password: PASSWORD }).then(() => null, (e: { code: string; body: { code_id: string } }) => e);
    expect(needed?.code).toBe('code_needed');
    const code = /\b(\d{6})\b/.exec(mails.at(-1)!.subject)![1]!;
    const me = await signInWithPassword(s, page, key, { email, password: PASSWORD, codeId: needed!.body.code_id, code });
    await expect(signInWithPassword(s, page, key, { email, password: 'alta parolă', browser: me.browser! })).rejects.toMatchObject({ code: 'password' });
    expect((await signInWithPassword(s, page, key, { email, password: PASSWORD, browser: me.browser! })).person.email).toBe(email);
    expect((await myWays(page, key, me)).ways.map(w => w.kind)).toEqual(['password']);
    const view = (await backboneCall<View>({ server: issuer, session: me.session, key, fetch: bridge }, 'GET', `/clinics/${clinicId}`)).body;
    const mine = memberKey(s, appId, me.secret, view.me.key_slot);
    expect(mine.publicKey).toBe(view.me.public_key);
    expect(openClinicKeys(s, clinicId, mine, view.keys, view.clinic.key_version, view.me.start_mark).latest).not.toBeNull();
  });

  it('adds a passkey to the same secret and signs in with it alone, takes a way in away, and signs out', async () => {
    // A phone at the app's own address, whose passkey answers the PRF question as it is used; the browser's calls are stood in for.
    const phone = new SoftAuthenticator({ rpId: new URL(BACK).hostname, origin: new URL(BACK).origin }), inside = randomBytes(32);
    type Options = { challenge: string; extensions: { prf: { eval: { first: string } } } };
    const gives = (json: object, o: Options) => ({ toJSON: () => ({ ...json, clientExtensionResults: { prf: { results: { first: createHmac('sha256', inside).update(o.extensions.prf.eval.first).digest('base64url') } } } }) });
    vi.stubGlobal('PublicKeyCredential', { parseCreationOptionsFromJSON: (o: unknown) => o, parseRequestOptionsFromJSON: (o: unknown) => o });
    vi.stubGlobal('navigator', { credentials: { create: async ({ publicKey: o }: { publicKey: Options }) => gives(phone.register(o.challenge), o), get: async ({ publicKey: o }: { publicKey: Options }) => gives(phone.assert(o.challenge), o) } });
    vi.stubGlobal('location', { hostname: new URL(BACK).hostname });
    vi.stubGlobal('document', { title: 'Clinica Exemplu' });
    try {
      const { page, key, me } = owner;
      const added = await addMyWay(s, page, key, me, { kind: 'passkey', label: 'Telefon' });
      expect(added).toMatchObject({ kind: 'passkey', name: 'Telefon' });
      const other = await pageKey(), back = await signInWithPasskey(s, page, other, { nonce: 'another-nonce' });
      expect(Buffer.from(back.secret).equals(Buffer.from(me.secret))).toBe(true);
      expect(clinicsOf(await spine.checkIdToken(back.idToken, 'another-nonce'))).toEqual([{ id: clinicId, member: ownerId, role: 'owner' }]);
      expect(Buffer.from(await heldSecret(await holdSecret(back.secret))).equals(Buffer.from(me.secret))).toBe(true);
      await signMeOut(page, other, back);
      await expect(myWays(page, other, back)).rejects.toMatchObject({ code: 'session' });
      await removeMyWay(page, key, me, added.id);
      await expect(signInWithPasskey(s, page, other)).rejects.toMatchObject({ code: 'passkey' });
      await expect(removeMyWay(page, key, me, (await myWays(page, key, me)).ways[0]!.id)).rejects.toMatchObject({ code: 'last' });
    } finally { vi.unstubAllGlobals(); }
  });

  it('makes the guide’s example values (docs/clinic-backbone.md, steps 1 and 10)', () => {
    const of = (byte: number, n = 32) => new Uint8Array(n).fill(byte), appId = 'AppExample000000000001';
    expect(memberKey(s, appId, of(4), 'MemberExample000000001').publicKey).toBe('x8rNWCzNCEs2Sz7yOTAKtB7q4VrOpWOz0arXCILzFR8');
    // From the guide's words alone.
    expect(toB64(s, s.crypto_generichash(32, s.from_string(`spine-clinic-secret:v1\n${appId}`), of(5)))).toBe('agMynliBV4dxgV0JjPsPi1ybMsvVeaByY-CmcIuwVdY');
    const root = s.crypto_pwhash(32, s.from_string('parolă de exemplu'.normalize('NFKC')), of(6, 16), 3, 65536 * 1024, s.crypto_pwhash_ALG_ARGON2ID13);
    expect([1, 2].map(n => toB64(s, s.crypto_kdf_derive_from_key(32, n, n === 1 ? 'spnclkey' : 'spnclaut', root)))).toEqual(['N7-zNhFYHbuP5Qx8QECEVZkRtYgwBFGkGzOQVJyqkyk', '9dPTOtddzNJRM9ps7-RYBNwjFmIrrD3_2kd3Y6hku1E']);
    // Step 10: a patient's key and wrapping key, and a record's own key.
    const patient = 'PatientExample00000000000000000000000000001';
    expect(patientKeyOf(s, appId, patient, of(4)).publicKey).toBe('m_5yIVyMNFC65Z7c522k5YVXHbpt-7Boyl893f0aml4');
    expect(toB64(s, s.crypto_generichash(32, s.from_string(`spine-patient-secret:v1\n${appId}\n${patient}`), of(5)))).toBe('_dc0dIBDnGjH1uH-fYd_1VPGXG-eOcJlOCaqDLbwTjI');
    expect(toB64(s, itemKey(s, of(7), 'RecordExample000000001'))).toBe('jtqT8FD57jN_fqL5NhT0q93lNi9JdGTxXVMH5JGWuls');
  });

  it('lets an owner who lost every way in back with the printed key, and nobody with their mailbox alone', async () => {
    const again = await beginStaff('ana-sc@cabinet.example', 'Ana Exemplu', true);
    expect((await backboneCall(again.at, 'GET', `/clinics/${clinicId}`)).status).toBe(404);
    await expect(deleteMe(again.page, again.key, again.me, { deleteClinics: true })).rejects.toMatchObject({ code: 'owner_out' });
    interface Attempt { challenge: string; public_key: string; member: string; key_version: number; recovery: SealedVersion[]; recovery_mark: string }
    const asked = async () => (await backboneCall<Attempt>(again.at, 'POST', `/clinics/${clinicId}/me/recovery`, {})).body;
    const back = async (attempt: Attempt, printed: ReturnType<typeof recoveryPair>, versions: Array<{ version: number; k: Uint8Array }>, check: string) => backboneCall(again.at, 'PUT', `/clinics/${clinicId}/me/recovery`, {
      ...rekeyBody(s, again.mine.keys, check, versions, [], again.mine.slot), challenge: attempt.challenge, proof: await recoveryProof(s, clinicId, attempt, printed, again.mine.keys.publicKey),
    });
    const attempt = await asked(), printed = recoveryPair(s, paper);
    const opened = openClinicKeys(s, clinicId, printed, attempt.recovery, attempt.key_version, attempt.recovery_mark);
    expect(opened.latest).not.toBeNull();
    const versions = [...opened.keys].map(([version, k]) => ({ version, k })), check = startCheck(s, clinicId, opened.keys.get(1)!);
    // Another paper, then the right one.
    expect((await back(attempt, recoveryPair(s, s.randombytes_buf(32)), versions, check)).body.code).toBe('recovery');
    const done = await back(await asked(), printed, versions, check);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    const view = (await backboneCall<{ me: { start_mark: string }; clinic: { key_version: number }; keys: SealedVersion[] }>(again.at, 'GET', `/clinics/${clinicId}`)).body;
    expect(openClinicKeys(s, clinicId, again.mine.keys, view.keys, view.clinic.key_version, view.me.start_mark).latest).toEqual(opened.latest);
  });
});
