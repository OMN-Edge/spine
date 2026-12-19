import { describe, it, expect } from 'vitest';
import { createAccountKeys } from './keys';
import { sodium, toB64, fromB64 } from './sodium';
import { certifiedDropbox, clinicDropbox, inboxTrust, fileOf, newInbox, openDelivery, openInboxKey, pinAppKey, recordFile, sealReply, sealToClinic, visitItems, CERTIFICATE_SKEW_MS, type Envelope, type InboxCode, type Signed } from './inbox';
import { dropboxKeyMessage } from 'spine-core/dropbox-certificate';

/** This browser's storage, as a page has it: what the device remembers of an app's inbox and of a clinic's drop-box versions is kept here. */
const stored = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => { stored.set(k, v); }, removeItem: (k: string) => { stored.delete(k); } } });
import { sealForApp } from './apps';
import { chunksOf } from './study';
import { MAX_KEPT_BYTES } from 'spine-core/kept-files';

/**
 * SECURITY.md M-60, M-61 and docs/integrations.md: a clinic's app, played here from the guide alone, opens what the person's device sealed to it when
 * they signed in with Spine, seals a signed visit to the inbox it names, and opens the reply; the patient's device opens only a delivery signed by the
 * app's registered key (pinned when the person allowed it, or on the first delivery for an inbox with no pin), and only with the account's keys.
 */
const FAST = { alg: 'argon2id13' as const, ops: 2, memKiB: 19456 };
const account = async () => (await createAccountKeys('a long enough master password', FAST)).unlocked;

/** The clinic's side, as the guide says to write it. */
async function clinicApp(name: string) {
  const s = await sodium();
  const sign = s.crypto_sign_keypair();
  const box = s.crypto_box_keypair();
  const clinic = { name, sign_key: toB64(s, sign.publicKey), box_key: toB64(s, box.publicKey) };
  return {
    clinic,
    /** The app's certificate of a version of one of its clinics' drop-box keys, as its server signs it. */
    certify: (app: string, clinic: string, version: number, publicKey: string) => toB64(s, s.crypto_sign_detached(s.from_string(dropboxKeyMessage({ app, clinic, version, public_key: publicKey })), sign.privateKey)),
    /** What the app says of a cabinet's key: the certificate as JSON, and the app's signature over those bytes. */
    vouch: (cert: Record<string, unknown>) => { const json = JSON.stringify(cert); return { cert: json, sig: toB64(s, s.crypto_sign_detached(s.from_string(json), sign.privateKey)) }; },
    send: (code: InboxCode, body: { kind: 'visit'; visit: Extract<Envelope, { kind: 'visit' }>['visit'] } | { kind: 'link_request'; request: Extract<Envelope, { kind: 'link_request' }>['request'] }) => {
      const envelope = JSON.stringify({ v: 1, clinic, at: '2026-12-09T10:00:00.000Z', ...body });
      const signed: Signed = { envelope, sig: toB64(s, s.crypto_sign_detached(s.from_string(envelope), sign.privateKey)) };
      return toB64(s, s.crypto_box_seal(s.from_string(JSON.stringify(signed)), fromB64(s, code.key)));
    },
    /** What the token response's `spine_sealed` holds, opened with the app's box key: the account's key it came from, and what was ticked. */
    signedIn: (sealed: string) => {
      const outer = JSON.parse(s.to_string(fromB64(s, sealed))) as { v: 1; from: string; box: string };
      const bytes = fromB64(s, outer.box);
      const nonce = bytes.slice(0, s.crypto_box_NONCEBYTES);
      return { from: outer.from, payload: JSON.parse(s.to_string(s.crypto_box_open_easy(bytes.slice(s.crypto_box_NONCEBYTES), nonce, fromB64(s, outer.from), box.privateKey))) };
    },
    read: (code: InboxCode, reply: string) => {
      const bytes = fromB64(s, reply);
      const nonce = bytes.slice(0, s.crypto_box_NONCEBYTES);
      return JSON.parse(s.to_string(s.crypto_box_open_easy(bytes.slice(s.crypto_box_NONCEBYTES), nonce, fromB64(s, code.key), box.privateKey)));
    },
  };
}

describe('a clinic’s inbox', () => {
  it('gives the app its inbox sealed when the person signs in, and takes only the app’s signed visits from the first', async () => {
    const sofia = await account();
    const inbox = await newInbox(sofia, 'https://spine.test');
    const s = await sodium();
    const albastra = await clinicApp('Clinica Albastră');
    const payload = { v: 1 as const, at: '2026-12-09T09:00:00.000Z', client_id: 'app-1', nonce: 'n-1', profile: { name: 'Sofia Exemplu', born: '1990-01-01' }, inbox: inbox.code };
    const sealed = await sealForApp(sofia, { id: 'app-1', box_key: albastra.clinic.box_key }, payload);
    const opened = albastra.signedIn(sealed);
    // Her key for this app: the same each time, not the account's, and another for every other app, so two apps cannot join her by it.
    expect(opened.from).not.toBe(toB64(s, sofia.publicKey));
    expect(albastra.signedIn(await sealForApp(sofia, { id: 'app-1', box_key: albastra.clinic.box_key }, payload)).from).toBe(opened.from);
    expect(albastra.signedIn(await sealForApp(sofia, { id: 'app-2', box_key: albastra.clinic.box_key }, payload)).from).not.toBe(opened.from);
    expect(opened.payload).toMatchObject({ client_id: 'app-1', nonce: 'n-1' });
    expect(opened.payload.profile).toEqual({ name: 'Sofia Exemplu', born: '1990-01-01' });
    const scanned = opened.payload.inbox as InboxCode;
    expect(scanned).toEqual({ v: 1, server: 'https://spine.test', inbox: inbox.id, key: inbox.publicKey, token: inbox.token });
    expect(inbox.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    // Another app cannot open it.
    const other = await clinicApp('Other');
    expect(() => other.signedIn(sealed)).toThrow();
    // Pinned when she allowed it: another key is refused from the very first delivery.
    const pinned = await pinAppKey(sofia, inbox.id, albastra.clinic.sign_key);
    const keyNow = await openInboxKey(sofia, inbox.id, inbox.sealedPrivateKey);
    const stranger = await clinicApp('Clinica Albastră');
    expect(await openDelivery(sofia, { id: inbox.id, public_key: inbox.publicKey, clinic_pin: pinned }, keyNow!, stranger.send(scanned, { kind: 'link_request', request: { hours: 2 } }))).toEqual({ ok: false, why: 'other_clinic' });

    const body = albastra.send(scanned, { kind: 'visit', visit: { date: '2026-12-09', title: 'Control', files: [{ name: 'plan.pdf', type: 'application/pdf', data: toB64(s, s.from_string('%PDF-1.4 invented')) }] } });
    const key = await openInboxKey(sofia, inbox.id, inbox.sealedPrivateKey);
    const first = await openDelivery(sofia, { id: inbox.id, public_key: inbox.publicKey, clinic_pin: null }, key!, body);
    expect(first).toMatchObject({ ok: true, envelope: { kind: 'visit', clinic: { name: 'Clinica Albastră' } } });
    const pin = first.ok ? first.pinNow : null;
    expect(pin).toBeTruthy();
    const file = await fileOf((first as { envelope: Extract<Envelope, { kind: 'visit' }> }).envelope.visit.files[0]);
    expect([file.name, file.type, await file.text()]).toEqual(['plan.pdf', 'application/pdf', '%PDF-1.4 invented']);

    // Once pinned, another clinic holding the token (or a server that seals its own) is refused.
    const impostor = await clinicApp('Clinica Albastră');
    expect(await openDelivery(sofia, { id: inbox.id, public_key: inbox.publicKey, clinic_pin: pin }, key!, impostor.send(scanned, { kind: 'link_request', request: { hours: 2 } }))).toEqual({ ok: false, why: 'other_clinic' });
    expect(await openDelivery(sofia, { id: inbox.id, public_key: inbox.publicKey, clinic_pin: pin }, key!, body)).toMatchObject({ ok: true, pinNow: null });
  });

  it('refuses a delivery whose signature is not its clinic’s, and opens the inbox only with the account’s keys', async () => {
    const [sofia, other] = await Promise.all([account(), account()]);
    const inbox = await newInbox(sofia, 'https://spine.test');
    const s = await sodium();
    const key = await openInboxKey(sofia, inbox.id, inbox.sealedPrivateKey);
    expect(await openInboxKey(other, inbox.id, inbox.sealedPrivateKey)).toBeNull();
    const clinic = await clinicApp('A');
    // An envelope that names A's key with a signature A did not make.
    const envelope = JSON.stringify({ v: 1, clinic: clinic.clinic, at: '2026-12-09T10:00:00.000Z', kind: 'link_request', request: { hours: 2 } });
    const forged = toB64(s, s.crypto_box_seal(s.from_string(JSON.stringify({ envelope, sig: toB64(s, new Uint8Array(64)) })), fromB64(s, inbox.publicKey)));
    expect(await openDelivery(sofia, { id: inbox.id, public_key: inbox.publicKey, clinic_pin: null }, key!, forged)).toEqual({ ok: false, why: 'not_signed' });
    expect(await openDelivery(sofia, { id: inbox.id, public_key: inbox.publicKey, clinic_pin: null }, key!, 'not-a-box')).toEqual({ ok: false, why: 'does_not_open' });
    // Signed by the clinic but not in the guide's shape (a visit with no files): not taken in.
    const visitWithout = clinic.send(inbox.code, { kind: 'visit', visit: { date: '2026-12-09', title: 'Control' } as never });
    expect(await openDelivery(sofia, { id: inbox.id, public_key: inbox.publicKey, clinic_pin: null }, key!, visitWithout)).toEqual({ ok: false, why: 'malformed' });
  });

  it('takes a visit with records, a file\'s and one alone, and fills what a record leaves out from the visit; a record not in the guide\'s form keeps the whole visit out', async () => {
    const sofia = await account();
    const inbox = await newInbox(sofia, 'https://spine.test');
    const key = await openInboxKey(sofia, inbox.id, inbox.sealedPrivateKey);
    const clinic = await clinicApp('Clinica Exemplu Dent');
    const s = await sodium();
    const pdf = toB64(s, s.from_string('%PDF-1.4 invented'));
    const body = clinic.send(inbox.code, { kind: 'visit', visit: {
      date: '2026-11-20', title: 'Control, dinte 36',
      files: [
        { name: 'plan.pdf', type: 'application/pdf', data: pdf, record: { fields: [{ label: 'Diagnostic', value: 'Carie\u0007 simplă 36' }] } },
        { name: 'factura.pdf', type: 'application/pdf', data: pdf },
      ],
      records: [{ title: 'Radiografie 36', text: 'Fără leziuni periapicale.' }],
    } });
    const opened = await openDelivery(sofia, { id: inbox.id, public_key: inbox.publicKey, clinic_pin: null }, key!, body);
    expect(opened.ok).toBe(true);
    const items = visitItems((opened as { envelope: Extract<Envelope, { kind: 'visit' }> }).envelope, 'Exemplu Dent (reviewed name)');
    expect(items.map(i => [i.file?.name ?? null, i.record])).toEqual([
      // The record's strings as checked, and the visit's title and date where it names none; its clinic is the inbox's (reviewed) name, not what the envelope calls itself.
      ['plan.pdf', { fields: [{ label: 'Diagnostic', value: 'Carie simplă 36' }], title: 'Control, dinte 36', date: '2026-11-20', provider: 'Exemplu Dent (reviewed name)' }],
      ['factura.pdf', null],
      [null, { title: 'Radiografie 36', text: 'Fără leziuni periapicale.', date: '2026-11-20', provider: 'Exemplu Dent (reviewed name)' }],
    ]);
    const written = recordFile(items[2]!.record!);
    expect(written.name).toBe('Radiografie 36.txt');
    expect(await written.text()).toBe('Radiografie 36\nExemplu Dent (reviewed name), 2026-11-20\n\nFără leziuni periapicale.');

    for (const bad of [
      { files: [{ name: 'a.pdf', type: 'application/pdf', data: pdf, record: { diagnosis: 'not in the guide' } }] },
      { files: [], records: [{ date: '2026-02-30' }] },
      { files: [], records: 'not a list' },
      // A visit that corrects an earlier one names its delivery id: a string of the form step 4 gave, nothing else.
      { files: [], records: [{ title: 'Nota' }], replaces: 42 },
      { files: [], records: [{ title: 'Nota' }], replaces: 'a/b' },
      { files: [], records: [{ title: 'Nota' }], replaces: '' },
    ]) {
      const sent = clinic.send(inbox.code, { kind: 'visit', visit: { date: '2026-11-20', title: 'Control', ...bad } as never });
      expect(await openDelivery(sofia, { id: inbox.id, public_key: inbox.publicKey, clinic_pin: null }, key!, sent)).toEqual({ ok: false, why: 'malformed' });
    }
    // A correction naming a delivery id as the guide gives it is taken in as it is, and says which visit it corrects.
    const corrects = clinic.send(inbox.code, { kind: 'visit', visit: { date: '2026-11-21', title: 'Control, corectat', files: [], records: [{ title: 'Control, corectat' }], replaces: '0f6a1c2e-9d3b-4c8a-8e51-3b7f2a9d4c10' } });
    const corrected = await openDelivery(sofia, { id: inbox.id, public_key: inbox.publicKey, clinic_pin: null }, key!, corrects);
    expect(corrected.ok && corrected.envelope.kind === 'visit' && corrected.envelope.visit.replaces).toBe('0f6a1c2e-9d3b-4c8a-8e51-3b7f2a9d4c10');
  });

  it('answers a request for a link in a box only the clinic opens, from the inbox made for it', async () => {
    const sofia = await account();
    const inbox = await newInbox(sofia, 'https://spine.test');
    const clinic = await clinicApp('Clinica Albastră');
    const key = await openInboxKey(sofia, inbox.id, inbox.sealedPrivateKey);
    const reply = await sealReply(key!, clinic.clinic.box_key, { v: 1, kind: 'link', address: 'https://spine.test/share/abc#key', until: '2026-12-09T12:00:00.000Z' });
    expect(clinic.read(inbox.code, reply)).toEqual({ v: 1, kind: 'link', address: 'https://spine.test/share/abc#key', until: '2026-12-09T12:00:00.000Z' });
  });

  it('seals an app’s link to the clinic’s drop box: the app opens the box and finds no address, the drop box’s key opens it (M-61)', async () => {
    const s = await sodium();
    const sofia = await account();
    const inbox = await newInbox(sofia, 'https://spine.test');
    const app = await clinicApp('Aplicația Exemplu');
    const key = await openInboxKey(sofia, inbox.id, inbox.sealedPrivateKey);
    const dropbox = s.crypto_box_keypair();
    const address = 'https://spine.test/share/abc#key';
    const shown = { version: 3, public_key: toB64(s, dropbox.publicKey), certificate: app.certify('app-0123456789abcdefghij', 'clinic-0123456789ab', 3, toB64(s, dropbox.publicKey)) };
    const certified = await certifiedDropbox(app.clinic.sign_key, { app: 'app-0123456789abcdefghij', clinic: 'clinic-0123456789ab' }, shown);
    const sealedAddress = await sealToClinic(address, certified!);
    const reply = await sealReply(key!, app.clinic.box_key, { v: 2, kind: 'link', clinic: 'clinic-0123456789ab', dropbox_version: 3, sealed_address: sealedAddress, until: '2026-12-17T13:00:00.000Z', opens: '2026-12-17T08:00:00.000Z', appointment: '2026-12-17T10:00:00.000Z' });
    const opened = app.read(inbox.code, reply) as Record<string, unknown>;
    expect(opened).toMatchObject({ v: 2, kind: 'link', clinic: 'clinic-0123456789ab', dropbox_version: 3 });
    expect(JSON.stringify(opened)).not.toContain('/share/');
    expect(s.to_string(s.crypto_box_seal_open(fromB64(s, opened.sealed_address as string), dropbox.publicKey, dropbox.privateKey))).toBe(address);
    // Another key, the app's own among them, opens nothing.
    const other = s.crypto_box_keypair();
    expect(() => s.crypto_box_seal_open(fromB64(s, opened.sealed_address as string), other.publicKey, other.privateKey)).toThrow();
  });

  it('seals a link only to a drop-box key the app’s pinned key vouched for, for this app, clinic and version (M-62)', async () => {
    const s = await sodium();
    const app = await clinicApp('Aplicația Exemplu');
    const other = await clinicApp('Altă aplicație');
    const at = { app: 'app-0123456789abcdefghij', clinic: 'clinic-vouched-0123456' };
    const key = toB64(s, s.crypto_box_keypair().publicKey);
    const good = app.certify(at.app, at.clinic, 2, key);
    expect(await certifiedDropbox(app.clinic.sign_key, at, { version: 2, public_key: key, certificate: good })).toEqual({ version: 2, public_key: key, certified: true });
    // None (a version made before certificates), one not in the form, one by another app's key, or one for another version, clinic, app or key: refused.
    const refused = [
      { version: 2, public_key: key, certificate: null },
      { version: 2, public_key: key },
      { version: 2, public_key: key, certificate: 'not-a-signature' },
      { version: 2, public_key: key, certificate: other.certify(at.app, at.clinic, 2, key) },
      { version: 3, public_key: key, certificate: good },
      { version: 2, public_key: toB64(s, s.crypto_box_keypair().publicKey), certificate: good },
      { version: 2, public_key: key, certificate: app.certify(at.app, 'clinic-somewhere-else', 2, key) },
      { version: 2, public_key: key, certificate: app.certify('app-another-one-abcdefg', at.clinic, 2, key) },
    ];
    for (const shown of refused) expect(await certifiedDropbox(app.clinic.sign_key, at, shown), JSON.stringify(shown)).toBeNull();
    // A Spine that gave another key, with a certificate by a key it holds, is refused against the key the device pinned.
    expect(await certifiedDropbox(app.clinic.sign_key, at, { version: 2, public_key: key, certificate: other.certify(at.app, at.clinic, 2, key) })).toBeNull();
    expect(await certifiedDropbox(other.clinic.sign_key, at, { version: 2, public_key: key, certificate: other.certify(at.app, at.clinic, 2, key) })).not.toBeNull();
  });

  it('takes a drop box only for the clinic asked for, and never an older version than this browser took for it', async () => {
    const s = await sodium();
    const app = await clinicApp('Aplicația Exemplu');
    const at = { app: 'app-rollback-0123456789', clinic: 'clinic-rollback-012345' };
    const keyOf = () => toB64(s, s.crypto_box_keypair().publicKey);
    const shown = (version: number, key = keyOf(), clinic = at.clinic) => ({ version, public_key: key, certificate: app.certify(at.app, clinic, version, key) });
    // An answer about another clinic of the same app, certified for that clinic, is not the one asked for.
    const elsewhere = shown(1, keyOf(), 'clinic-elsewhere-01234');
    expect(await clinicDropbox(app.clinic.sign_key, at, { clinic: { id: 'clinic-elsewhere-01234' }, dropbox: elsewhere })).toBeNull();
    expect(await clinicDropbox(app.clinic.sign_key, at, { clinic: { id: at.clinic }, dropbox: null })).toBeNull();
    // Version 3 taken; then 2, though the app certified it once, is refused; 3 again and 4 are taken.
    expect(await clinicDropbox(app.clinic.sign_key, at, { clinic: { id: at.clinic }, dropbox: shown(3) })).not.toBeNull();
    expect(await certifiedDropbox(app.clinic.sign_key, at, shown(2))).toBeNull();
    expect(await certifiedDropbox(app.clinic.sign_key, at, shown(3))).not.toBeNull();
    expect(await certifiedDropbox(app.clinic.sign_key, at, shown(4))).not.toBeNull();
    expect(await certifiedDropbox(app.clinic.sign_key, at, shown(3))).toBeNull();
  });

  it('takes nothing for an app’s inbox the server shows with no pin: a self-signed delivery is not pinned (M-61)', async () => {
    const sofia = await account();
    const inbox = await newInbox(sofia, 'https://spine.test');
    const key = (await openInboxKey(sofia, inbox.id, inbox.sealedPrivateKey))!;
    const server = await clinicApp('A server that dropped the pin');
    const body = server.send(inbox.code, { kind: 'link_request', request: { hours: 2, clinic: 'clinic-0123456789abcdef' } });
    expect(await openDelivery(sofia, { id: inbox.id, public_key: inbox.publicKey, clinic_pin: null, app_id: 'app-1' }, key, body)).toEqual({ ok: false, why: 'other_clinic' });
  });

  it('remembers an app’s inbox here, so the server cannot strip its pin or its app, nor swap the pinned key (M-61)', async () => {
    const sofia = await account();
    const inbox = await newInbox(sofia, 'https://spine.test');
    const key = (await openInboxKey(sofia, inbox.id, inbox.sealedPrivateKey))!;
    const app = await clinicApp('Aplicația Exemplu');
    const pin = await pinAppKey(sofia, inbox.id, app.clinic.sign_key, 'app-remembered-1');
    expect(await inboxTrust(sofia, { id: inbox.id, clinic_pin: pin, app_id: 'app-remembered-1' })).toEqual({ kind: 'app', app: 'app-remembered-1', key: app.clinic.sign_key });
    // The server's record changed: no pin, no app (which would make the link's address go out in clear), another app, or a pin of another key.
    const other = await clinicApp('Another');
    const otherPin = await pinAppKey(sofia, inbox.id, other.clinic.sign_key);
    for (const shown of [{ clinic_pin: null, app_id: 'app-remembered-1' }, { clinic_pin: pin, app_id: null }, { clinic_pin: null, app_id: null }, { clinic_pin: pin, app_id: 'app-another-01' }, { clinic_pin: otherPin, app_id: 'app-remembered-1' }]) {
      expect(await inboxTrust(sofia, { id: inbox.id, ...shown }), JSON.stringify(shown)).toEqual({ kind: 'changed' });
    }
    // And a delivery to it shown as no app's, with no pin, is not taken in and pins nothing.
    const body = other.send(inbox.code, { kind: 'link_request', request: { hours: 2 } });
    expect(await openDelivery(sofia, { id: inbox.id, public_key: inbox.publicKey, clinic_pin: null, app_id: null }, key, body)).toEqual({ ok: false, why: 'other_clinic' });
    // An inbox no app made still takes its first sender's key.
    const own = await newInbox(sofia, 'https://spine.test');
    expect(await inboxTrust(sofia, { id: own.id, clinic_pin: null, app_id: null })).toEqual({ kind: 'own', key: null });
  });

  it('reads the clinic a request for a link names, and refuses one that is not an id', async () => {
    const sofia = await account();
    const inbox = await newInbox(sofia, 'https://spine.test');
    const key = (await openInboxKey(sofia, inbox.id, inbox.sealedPrivateKey))!;
    const app = await clinicApp('Aplicația Exemplu');
    const open = (request: unknown) => openDelivery(sofia, { id: inbox.id, public_key: inbox.publicKey, clinic_pin: null }, key, app.send(inbox.code, { kind: 'link_request', request } as never));
    const named = await open({ hours: 2, clinic: 'clinic-0123456789ab' });
    expect(named.ok && named.envelope.kind === 'link_request' && named.envelope.request.clinic).toBe('clinic-0123456789ab');
    expect((await open({ hours: 2, clinic: '../x' })).ok).toBe(false);
  });
  it('takes a visit that offers large files, in the form the guide gives, and refuses one with a study that is not', async () => {
    const sofia = await account();
    const inbox = await newInbox(sofia, 'https://spine.test');
    const key = (await openInboxKey(sofia, inbox.id, inbox.sealedPrivateKey))!;
    const clinic = await clinicApp('Clinica Albastră');
    const study = { id: 'study-0123456789abcdef', inbox: inbox.id, name: 'cbct-exemplu.zip', type: 'application/zip', size: 9_000_000, chunks: 3, key: 'k'.repeat(43), hash: 'h'.repeat(43) };
    const send = (studies: unknown) => clinic.send(inbox.code, { kind: 'visit', visit: { date: '2026-12-09', title: 'Control', files: [], studies } as never });
    const open = (body: string) => openDelivery(sofia, { id: inbox.id, public_key: inbox.publicKey, clinic_pin: null }, key, body);
    expect(await open(send([study]))).toMatchObject({ ok: true, envelope: { visit: { studies: [study] } } });
    // How large a study may be is the server's setting, which refused a larger one before it was sent: one past 2 GiB is taken, up to what a kept file can be.
    const large = { ...study, size: 3 * 1024 ** 3, chunks: chunksOf(3 * 1024 ** 3) };
    expect(await open(send([large]))).toMatchObject({ ok: true, envelope: { visit: { studies: [large] } } });
    const past = MAX_KEPT_BYTES + 1;
    for (const bad of [{ ...study, inbox: 'inbox-of-another-0001' }, { ...study, inbox: undefined }, { ...study, chunks: 2 }, { ...study, key: 'short' }, { ...study, size: 0 }, { ...study, size: past, chunks: chunksOf(past) }, { ...study, id: 'x' }, { ...study, name: '' }, 'not an object']) {
      expect(await open(send([bad]))).toEqual({ ok: false, why: 'malformed' });
    }
    expect(await open(send(Array.from({ length: 6 }, () => study)))).toEqual({ ok: false, why: 'malformed' });
    expect(await open(send('not a list'))).toEqual({ ok: false, why: 'malformed' });
  });

  /** A visit signed with a cabinet's own key (the app's server never holds it) and the certificate the app made for that key: the guide's step 4, played whole. */
  describe('signed with a cabinet’s key', () => {
    const DAY = 24 * 3_600_000;
    const T0 = Date.parse('2026-12-09T10:00:00.000Z');
    const iso = (ms: number) => new Date(ms).toISOString();
    async function setup() {
      const sofia = await account();
      const s = await sodium();
      const inbox = await newInbox(sofia, 'https://spine.test');
      const key = (await openInboxKey(sofia, inbox.id, inbox.sealedPrivateKey))!;
      const app = await clinicApp('Clinica Albastră');
      const pin = await pinAppKey(sofia, inbox.id, app.clinic.sign_key);
      const cabinet = s.crypto_sign_keypair();
      const cert = (over: Record<string, unknown> = {}) => app.vouch({ v: 1, app: 'app-1', cabinet: 'cabinet-7', name: 'Cabinet Dr. Exemplu', key: toB64(s, cabinet.publicKey), not_before: iso(T0 - DAY), not_after: iso(T0 + 30 * DAY), ...over });
      /** The envelope the staff browser makes, signed with `by` (the cabinet's key), sealed to the inbox. */
      const deliver = (via: unknown, over: Record<string, unknown> = {}, by: Uint8Array = cabinet.privateKey) => {
        const envelope = JSON.stringify({ v: 1, clinic: app.clinic, at: iso(T0), via, kind: 'visit', visit: { date: '2026-12-09', title: 'Control, tooth 36', files: [], records: [{ title: 'Control, tooth 36' }] }, ...over });
        const signed: Signed = { envelope, sig: toB64(s, s.crypto_sign_detached(s.from_string(envelope), by)) };
        return toB64(s, s.crypto_box_seal(s.from_string(JSON.stringify(signed)), fromB64(s, inbox.code.key)));
      };
      const open = (body: string, arrivedAt = T0, appId: string | null = 'app-1', clinic_pin: string | null = pin) => openDelivery(sofia, { id: inbox.id, public_key: inbox.publicKey, clinic_pin, app_id: appId }, key, body, arrivedAt);
      return { s, sofia, inbox, key, app, cabinet, cert, deliver, open };
    }

    it('takes a visit signed with the cabinet’s key through the app’s certificate, and says which cabinet', async () => {
      const t = await setup();
      const opened = await t.open(t.deliver(t.cert()));
      expect(opened).toMatchObject({ ok: true, pinNow: null, via: { name: 'Cabinet Dr. Exemplu', cabinet: 'cabinet-7' } });
    });

    it('still takes a visit signed by the app itself, with no cabinet', async () => {
      const t = await setup();
      const body = t.app.send(t.inbox.code, { kind: 'visit', visit: { date: '2026-12-09', title: 'Control', files: [] } });
      expect(await t.open(body)).toMatchObject({ ok: true, via: null });
    });

    it('goes by the time the visit reached Spine, so one that waited for the device is good after the certificate ends, and one that arrived after it is not', async () => {
      const t = await setup();
      const body = t.deliver(t.cert());
      expect((await t.open(body, T0 + 2 * DAY)).ok).toBe(true);
      // Arrived after the certificate ended (a key that has been replaced): refused, though the envelope says it was signed in time.
      expect(await t.open(body, T0 + 31 * DAY)).toEqual({ ok: false, why: 'certificate' });
      // Signed before it began, or arrived before it began.
      expect(await t.open(t.deliver(t.cert(), { at: iso(T0 - 2 * DAY) }))).toEqual({ ok: false, why: 'certificate' });
      expect(await t.open(body, T0 - 2 * DAY)).toEqual({ ok: false, why: 'certificate' });
      // The ten minutes of skew at the end are allowed, and no more.
      const inside = T0 + 30 * DAY + CERTIFICATE_SKEW_MS - 1000;
      const outside = T0 + 30 * DAY + CERTIFICATE_SKEW_MS + 1000;
      expect((await t.open(t.deliver(t.cert(), { at: iso(inside) }), inside)).ok).toBe(true);
      expect((await t.open(t.deliver(t.cert(), { at: iso(outside) }), outside)).ok).toBe(false);
    });

    it('refuses a certificate for another app, a cabinet key that is not the certified one, and a certificate the pinned app did not sign', async () => {
      const t = await setup();
      const s = t.s;
      expect(await t.open(t.deliver(t.cert({ app: 'app-2' })))).toEqual({ ok: false, why: 'certificate' });
      // Signed with another key than the one the certificate names.
      expect(await t.open(t.deliver(t.cert(), {}, s.crypto_sign_keypair().privateKey))).toEqual({ ok: false, why: 'certificate' });
      // A certificate another app made (its own key) for this cabinet, under the pinned app's name.
      const stranger = await clinicApp('Alta');
      const otherCert = stranger.vouch({ v: 1, app: 'app-1', cabinet: 'cabinet-7', name: 'Cabinet Dr. Exemplu', key: toB64(s, t.cabinet.publicKey), not_before: iso(T0 - DAY), not_after: iso(T0 + DAY) });
      expect(await t.open(t.deliver(otherCert))).toEqual({ ok: false, why: 'certificate' });
      // An envelope that names another app's key as its clinic is not this inbox's app.
      const envelope = JSON.stringify({ v: 1, clinic: stranger.clinic, at: iso(T0), via: otherCert, kind: 'visit', visit: { date: '2026-12-09', title: 'x', files: [] } });
      const body = toB64(s, s.crypto_box_seal(s.from_string(JSON.stringify({ envelope, sig: toB64(s, s.crypto_sign_detached(s.from_string(envelope), t.cabinet.privateKey)) })), fromB64(s, t.inbox.code.key)));
      expect(await t.open(body)).toEqual({ ok: false, why: 'other_clinic' });
    });

    it('refuses a tampered envelope and a tampered certificate', async () => {
      const t = await setup();
      const envelope = JSON.stringify({ v: 1, clinic: t.app.clinic, at: iso(T0), via: t.cert(), kind: 'visit', visit: { date: '2026-12-09', title: 'Control', files: [] } });
      const signed: Signed = { envelope, sig: toB64(t.s, t.s.crypto_sign_detached(t.s.from_string(envelope), t.cabinet.privateKey)) };
      expect((await t.open(toB64(t.s, t.s.crypto_box_seal(t.s.from_string(JSON.stringify(signed)), fromB64(t.s, t.inbox.code.key))))).ok).toBe(true);
      const altered: Signed = { ...signed, envelope: envelope.replace('Control', 'Extraction') };
      expect(await t.open(toB64(t.s, t.s.crypto_box_seal(t.s.from_string(JSON.stringify(altered)), fromB64(t.s, t.inbox.code.key))))).toEqual({ ok: false, why: 'certificate' });
      // A certificate edited after the app signed it (a longer life) is no longer the app's.
      const good = t.cert();
      const longer = { cert: good.cert.replace(/"not_after":"[^"]+"/, `"not_after":"${iso(T0 + 300 * DAY)}"`), sig: good.sig };
      expect(await t.open(t.deliver(longer))).toEqual({ ok: false, why: 'certificate' });
      const shifted = { cert: good.cert.replace('Cabinet Dr. Exemplu', 'Cabinet Dr. Altul'), sig: good.sig };
      expect(await t.open(t.deliver(shifted))).toEqual({ ok: false, why: 'certificate' });
      // A certificate the app signed with a life of more than ninety days.
      expect(await t.open(t.deliver(t.cert({ not_after: iso(T0 + 91 * DAY) })))).toEqual({ ok: false, why: 'certificate' });
    });

    it('takes a certificate only from an inbox pinned to its app, in the guide’s form', async () => {
      const t = await setup();
      // An app's inbox the server shows with no pin is not one this device takes anything from (M-61).
      expect(await t.open(t.deliver(t.cert()), T0, 'app-1', null)).toEqual({ ok: false, why: 'other_clinic' });
      expect(await t.open(t.deliver(t.cert()), T0, null)).toEqual({ ok: false, why: 'not_signed' });
      for (const bad of [{ key: 'AAAA' }, { cabinet: 'not a valid id!' }, { name: '' }, { v: 2 }, { not_before: 'yesterday' }]) {
        expect(await t.open(t.deliver(t.cert(bad)))).toEqual({ ok: false, why: 'certificate' });
      }
      expect(await t.open(t.deliver({ cert: 'not json', sig: 'x' }))).toEqual({ ok: false, why: 'certificate' });
      expect(await t.open(t.deliver('not an object'))).toEqual({ ok: false, why: 'malformed' });
    });

    it('shows a cabinet’s name without control or invisible characters', async () => {
      const t = await setup();
      const opened = await t.open(t.deliver(t.cert({ name: 'Cabinet‮ Dr.\u0007 Exemplu' })));
      expect(opened).toMatchObject({ ok: true, via: { name: 'Cabinet Dr. Exemplu' } });
    });
  });
});

describe('why a delivery was refused, as the app is told', () => {
  it('is coarse: the form, the signature, the certificate, or other', async () => {
    const { refusalReason } = await import('./inbox');
    expect(refusalReason('malformed')).toBe('form');
    expect(refusalReason('does_not_open')).toBe('form');
    expect(refusalReason('not_signed')).toBe('signature');
    expect(refusalReason('other_clinic')).toBe('signature');
    expect(refusalReason('certificate')).toBe('certificate');
  });
});
