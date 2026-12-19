import { sodium, toB64, fromB64 } from './sodium.js';
import { open, seal } from './seal.js';
import { openPin, sealPin } from './delegation.js';
import type { UnlockedKeys } from './keys.js';
import { clinicRecordText, parseClinicRecord, type ClinicRecord } from 'spine-core/clinic-record';
import { DROPBOX_CERTIFICATE, dropboxKeyMessage } from 'spine-core/dropbox-certificate';
import { MAX_STUDY_BYTES, chunksOf, type StudyOffered } from './study.js';

/**
 * A clinic's app a patient allowed to send them visits (docs/integrations.md, SECURITY.md **M-60**, **M-61**), on the patient's device. When they
 * allow it, the device makes an inbox: an X25519 key pair (the private half sealed under the account key, so every device of the account opens it)
 * and a random token. The server's address, the inbox's id, its public key and the token go to the app sealed with what else they ticked (`apps.ts`).
 *
 * A delivery is a sealed box to the inbox's key (`crypto_box_seal`) holding an envelope signed with the clinic's Ed25519 key
 * (`crypto_sign_detached` over the envelope's JSON as sent). Anyone could make a sealed box, so the signature is what says who sent it: the
 * device pins the app's registered signing key when the person allows it (or, for an inbox with no pin, the first delivery's), under the account key,
 * and opens nothing signed with another one after. A visit may instead be signed by a cabinet's own key, which the app vouches for with a
 * short certificate it signs with its own registered key (`via`, below): the app's server then never holds the key that signs, and cannot read a
 * visit its cabinet's staff browser sealed. A reply
 * (a link for the visit, or no) is a box from the inbox's private key to the clinic's box key (`crypto_box_easy`), so the clinic knows it came from
 * the inbox it scanned. The wire format is the guide's; `inbox.test.ts` plays the clinic from it.
 */

const keyContext = (inboxId: string) => `spine/v1/inbox/${inboxId}/key`;
const pinContext = (inboxId: string) => `inbox:${inboxId}`;

/** What a clinic's app is told of the inbox made for it, inside what the person's device sealed to it. */
export interface InboxCode { v: 1; server: string; inbox: string; key: string; token: string }

export interface NewInbox { id: string; publicKey: string; sealedPrivateKey: string; token: string; tokenHash: string; code: InboxCode }

/** A clinic, as its own envelope says: its name, the key it signs with and the key a reply is boxed to. */
export interface ClinicSaid { name: string; sign_key: string; box_key: string }
/** A file of a visit; `record`, when the clinic sends one, is what it says the file holds, read in place of it (`clinic-record.ts`). */
export interface DeliveredFile { name: string; type: string; data: string; record?: ClinicRecord }
/** At most this many files and records in one visit: a larger one is sent in several deliveries. */
export const VISIT_ITEMS = 20;
/** At most this many large files in one visit. */
export const MAX_STUDIES = 5;
/**
 * What an app says of a cabinet's key: the cabinet (its id and its name for itself), the Ed25519 public key its staff devices sign with, and the days it is
 * good for (ninety at most). The app signs this JSON, as sent, with its registered signing key: `via` holds the string and the signature.
 */
export interface CabinetCertificate { v: 1; app: string; cabinet: string; name: string; key: string; not_before: string; not_after: string }
export interface Vouched { cert: string; sig: string }
/** The longest a certificate may be good for. */
export const CERTIFICATE_DAYS = 90;
/** How far a clock may be off the certificate's days, for the clinic's and for Spine's own. */
export const CERTIFICATE_SKEW_MS = 10 * 60_000;
/** Who sent a visit signed with a cabinet's key: the cabinet's name (the app's word, as the app's own name is not checked either) and its id. */
export interface ViaCabinet { name: string; cabinet: string }

export type Envelope = { v: 1; clinic: ClinicSaid; at: string; /** Present when the visit is signed with a cabinet's key, which `clinic`'s app vouches for. */ via?: Vouched } & (
  /** `records`: visits the clinic sent as a record alone, with no file. */
  | { kind: 'visit'; visit: { date: string; title: string; note?: string; files: DeliveredFile[]; records?: ClinicRecord[]; /** Large files the visit offers, kept as they are and not read (`study.ts`). */ studies?: StudyOffered[]; /** The delivery of an earlier visit of this inbox this one corrects: its documents are replaced by this visit's. */ replaces?: string } }
  | { kind: 'link_request'; request: { hours: number; note?: string; /** For an app's inbox: the app's clinic the link is for, whose drop box its address is sealed to. */ clinic?: string } }
);
export interface Signed { envelope: string; sig: string }

const hex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, '0')).join('');

export async function newInbox(unlocked: UnlockedKeys, server: string): Promise<NewInbox> {
  const s = await sodium();
  const id = toB64(s, s.randombytes_buf(18));
  const pair = s.crypto_box_keypair();
  const token = toB64(s, s.randombytes_buf(32));
  const tokenHash = hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)));
  const publicKey = toB64(s, pair.publicKey);
  return {
    id, publicKey, token, tokenHash,
    sealedPrivateKey: toB64(s, await seal(unlocked.accountKey, pair.privateKey, keyContext(id))),
    code: { v: 1, server, inbox: id, key: publicKey, token },
  };
}

/** The inbox's private key, opened under the account key; null if it does not open (another account's, or damaged). */
export async function openInboxKey(unlocked: UnlockedKeys, inboxId: string, sealedPrivateKey: string): Promise<Uint8Array | null> {
  const s = await sodium();
  try { return await open(unlocked.accountKey, fromB64(s, sealedPrivateKey), keyContext(inboxId)); } catch { return null; }
}

export type Opened =
  | { ok: true; envelope: Envelope; pinNow: string | null; via: ViaCabinet | null }
  | { ok: false; why: 'does_not_open' | 'not_signed' | 'other_clinic' | 'malformed' | 'certificate' };

/** Why a delivery was refused, as the app is told (SECURITY.md M-61): coarse, so the cabinet can act (fix the form, the signature or the certificate) and nothing of the content. */
export const refusalReason = (why: Extract<Opened, { ok: false }>['why']): 'form' | 'signature' | 'certificate' | 'other' =>
  why === 'malformed' || why === 'does_not_open' ? 'form' : why === 'not_signed' || why === 'other_clinic' ? 'signature' : why === 'certificate' ? 'certificate' : 'other';

/**
 * A delivery, opened and checked: the box opens with the inbox's key, the envelope is signed by the key it names, and that key is the pinned one
 * (or, on the first delivery, becomes it: `pinNow` is the pin to keep).
 */
export async function openDelivery(unlocked: UnlockedKeys, inbox: { id: string; public_key: string; clinic_pin: string | null; app_id?: string | null }, privateKey: Uint8Array, body: string, arrivedAt: number = Date.now()): Promise<Opened> {
  const s = await sodium();
  let signed: Signed;
  try {
    const plain = s.crypto_box_seal_open(fromB64(s, body), fromB64(s, inbox.public_key), privateKey);
    signed = JSON.parse(s.to_string(plain)) as Signed;
  } catch { return { ok: false, why: 'does_not_open' }; }
  let envelope: Envelope;
  try { envelope = JSON.parse(signed.envelope) as Envelope; } catch { return { ok: false, why: 'malformed' }; }
  if (envelope?.v !== 1 || typeof envelope.clinic?.sign_key !== 'string' || typeof envelope.clinic?.box_key !== 'string' || typeof envelope.clinic?.name !== 'string') return { ok: false, why: 'malformed' };
  // Each kind carries what it needs, in the form the guide gives: anything else is not taken in, whoever signed it.
  const isFile = (f: unknown) => !!f && typeof (f as DeliveredFile).name === 'string' && typeof (f as DeliveredFile).type === 'string' && typeof (f as DeliveredFile).data === 'string';
  const b64id = /^[A-Za-z0-9_-]{16,64}$/, b64key = /^[A-Za-z0-9_-]{43}$/;
  const isStudy = (x: unknown) => { const o = x as StudyOffered; return !!o && typeof o.id === 'string' && b64id.test(o.id) && o.inbox === inbox.id && typeof o.name === 'string' && o.name.length >= 1 && o.name.length <= 200 && typeof o.type === 'string' && o.type.length <= 100
    && Number.isSafeInteger(o.size) && o.size >= 1 && o.size <= MAX_STUDY_BYTES && o.chunks === chunksOf(o.size) && typeof o.key === 'string' && b64key.test(o.key) && typeof o.hash === 'string' && b64key.test(o.hash); };
  const shaped = envelope.kind === 'visit'
    ? typeof envelope.visit?.date === 'string' && typeof envelope.visit?.title === 'string' && Array.isArray(envelope.visit?.files) && envelope.visit.files.every(isFile)
      && (envelope.visit.records === undefined || Array.isArray(envelope.visit.records))
      && (envelope.visit.replaces === undefined || (typeof envelope.visit.replaces === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(envelope.visit.replaces)))
      && (envelope.visit.studies === undefined || (Array.isArray(envelope.visit.studies) && envelope.visit.studies.length <= MAX_STUDIES && envelope.visit.studies.every(isStudy)))
    : envelope.kind === 'link_request' && typeof envelope.request?.hours === 'number' && Number.isFinite(envelope.request.hours)
      && (envelope.request.clinic === undefined || (typeof envelope.request.clinic === 'string' && b64id.test(envelope.request.clinic)));
  if (!shaped) return { ok: false, why: 'malformed' };
  if (envelope.via !== undefined && (typeof envelope.via !== 'object' || envelope.via === null || typeof envelope.via.cert !== 'string' || typeof envelope.via.sig !== 'string')) return { ok: false, why: 'malformed' };
  if (envelope.kind === 'visit') {
    // A record is the clinic's word on what the file holds, kept as it says: one that does not check makes the whole visit not taken in, as any
    // other part not in the guide's form does. What is kept is the record as checked, its strings made safe.
    const checked = (r: unknown): ClinicRecord | null => { const p = parseClinicRecord(r); return p.ok ? p.record : null; };
    const files = envelope.visit.files.map(f => (f.record === undefined ? f : { ...f, record: checked(f.record) }));
    const records = (envelope.visit.records ?? []).map(checked);
    if (files.some(f => f.record === null) || records.some(r => r === null)) return { ok: false, why: 'malformed' };
    envelope = { ...envelope, visit: { ...envelope.visit, files: files as DeliveredFile[], records: records as ClinicRecord[] } };
  }
  // Whom this inbox is pinned to: an app's inbox always has its app's key pinned (from when the person allowed the app), so one the server shows with no pin, or
  // with another app or none than this device remembers, takes nothing; only an inbox no app made takes its first sender's key.
  const trust = await inboxTrust(unlocked, inbox);
  if (trust.kind === 'changed') return { ok: false, why: 'other_clinic' };
  // Signed with a cabinet's key: only for an inbox pinned to its app, and only once the app's certificate for that key checks.
  let via: ViaCabinet | null = null;
  let signKey: Uint8Array;
  if (envelope.via !== undefined) {
    if (trust.kind !== 'app') return { ok: false, why: 'not_signed' };
    if (trust.key !== envelope.clinic.sign_key) return { ok: false, why: 'other_clinic' };
    const pinned = fromB64(s, trust.key);
    const checked = vouchedKey(s, envelope.via, pinned, trust.app, Date.parse(envelope.at), arrivedAt);
    if (!checked.ok) return { ok: false, why: checked.why };
    signKey = checked.key;
    via = checked.via;
    // The visit says a cabinet wrote it, and its signature is not that cabinet's key: said to the app as a certificate problem, since the certificate is what named the key.
    try {
      if (!s.crypto_sign_verify_detached(fromB64(s, signed.sig), s.from_string(signed.envelope), signKey)) return { ok: false, why: 'certificate' };
    } catch { return { ok: false, why: 'certificate' }; }
    return { ok: true, envelope, pinNow: null, via };
  }
  try {
    signKey = fromB64(s, envelope.clinic.sign_key);
    if (!s.crypto_sign_verify_detached(fromB64(s, signed.sig), s.from_string(signed.envelope), signKey)) return { ok: false, why: 'not_signed' };
  } catch { return { ok: false, why: 'not_signed' }; }
  if (trust.key !== null) {
    if (trust.key !== envelope.clinic.sign_key) return { ok: false, why: 'other_clinic' };
    return { ok: true, envelope, pinNow: null, via };
  }
  return { ok: true, envelope, pinNow: await sealPin(unlocked.accountKey, pinContext(inbox.id), signKey), via };
}

/** Inboxes this device knows are an app's, by their id: the app and its signing key the inbox was pinned to. Kept in this browser, best effort, as `practice.ts` keeps a doctor's key. */
const APP_INBOXES = 'spine.app-inboxes';
function rememberedAppInbox(inboxId: string): { app: string; key: string } | null {
  try { return (JSON.parse(localStorage.getItem(APP_INBOXES) ?? '{}') as Record<string, { app: string; key: string }>)[inboxId] ?? null; } catch { return null; }
}
function rememberAppInbox(inboxId: string, app: string, key: string): void {
  try {
    const held = JSON.parse(localStorage.getItem(APP_INBOXES) ?? '{}') as Record<string, { app: string; key: string }>;
    if (held[inboxId]?.app === app && held[inboxId]?.key === key) return;
    delete held[inboxId];
    localStorage.setItem(APP_INBOXES, JSON.stringify(Object.fromEntries([...Object.entries(held), [inboxId, { app, key }]].slice(-500))));
  } catch { /* storage off: the pin at the server alone */ }
}

/**
 * Whom a device trusts an inbox's sender by (SECURITY.md M-60, M-61): `app` for an app's inbox, its app and the signing key pinned when the person allowed it
 * (sealed under the account key, so the server can drop it but not make one); `own` for an inbox a clinic's own software made, with the key its first delivery
 * pinned (null before that); `changed` when the server's record does not hold: an app's inbox with no pin, a pin that does not open, or, for an inbox this
 * browser remembers as an app's, another app, none, or another key. A device that never saw the inbox (a new browser) has only the server's record to go by.
 */
export async function inboxTrust(unlocked: UnlockedKeys, inbox: { id: string; clinic_pin: string | null; app_id?: string | null }): Promise<{ kind: 'app'; app: string; key: string } | { kind: 'own'; key: string | null } | { kind: 'changed' }> {
  const s = await sodium();
  const remembered = rememberedAppInbox(inbox.id);
  const app = typeof inbox.app_id === 'string' && inbox.app_id ? inbox.app_id : null;
  if (remembered && app !== remembered.app) return { kind: 'changed' };
  if (!inbox.clinic_pin) return app ? { kind: 'changed' } : { kind: 'own', key: null };
  const opened = await openPin(unlocked.accountKey, pinContext(inbox.id), inbox.clinic_pin);
  if (!opened) return { kind: 'changed' };
  const key = toB64(s, opened);
  if (!app) return { kind: 'own', key };
  if (remembered && remembered.key !== key) return { kind: 'changed' };
  rememberAppInbox(inbox.id, app, key);
  return { kind: 'app', app, key };
}

const CERT_ID = /^[A-Za-z0-9_-]{1,64}$/;
const DAY_MS = 24 * 3_600_000;

/**
 * The cabinet's key an app vouches for, or why not. The certificate is the app's: its signature checks with the app's pinned key; it names this inbox's
 * app (so another app's certificate for the same cabinet id vouches for nothing here); its form is the guide's (a certificate with another key, a longer
 * life or any other shape is not taken); and both the time the clinic says it signed (`at`) and the time the visit reached Spine (`arrivedAt`, which
 * Spine's clock wrote, so the clinic's and the patient's clocks decide nothing) lie within its days, give or take ten minutes. A visit that waited for
 * the patient's device is therefore still good once the certificate has ended.
 */
function vouchedKey(s: Awaited<ReturnType<typeof sodium>>, via: Vouched, appKey: Uint8Array, appId: string, at: number, arrivedAt: number): { ok: true; key: Uint8Array; via: ViaCabinet } | { ok: false; why: 'certificate' } {
  let cert: CabinetCertificate;
  try { cert = JSON.parse(via.cert) as CabinetCertificate; } catch { return { ok: false, why: 'certificate' }; }
  const from = Date.parse(cert?.not_before), to = Date.parse(cert?.not_after);
  const name = typeof cert?.name === 'string' ? cert.name.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim() : '';
  if (cert?.v !== 1 || typeof cert.app !== 'string' || typeof cert.cabinet !== 'string' || !CERT_ID.test(cert.cabinet) || typeof cert.key !== 'string' || !name || name.length > 100
    || !Number.isFinite(from) || !Number.isFinite(to) || to <= from || to - from > CERTIFICATE_DAYS * DAY_MS || !Number.isFinite(at)) return { ok: false, why: 'certificate' };
  let key: Uint8Array;
  try {
    key = fromB64(s, cert.key);
    if (key.length !== s.crypto_sign_PUBLICKEYBYTES) return { ok: false, why: 'certificate' };
    if (!s.crypto_sign_verify_detached(fromB64(s, via.sig), s.from_string(via.cert), appKey)) return { ok: false, why: 'certificate' };
  } catch { return { ok: false, why: 'certificate' }; }
  if (cert.app !== appId) return { ok: false, why: 'certificate' };
  const within = (t: number) => t >= from - CERTIFICATE_SKEW_MS && t <= to + CERTIFICATE_SKEW_MS;
  if (!within(at) || !within(arrivedAt)) return { ok: false, why: 'certificate' };
  return { ok: true, key, via: { name, cabinet: cert.cabinet } };
}

/**
 * What the patient's device answers a clinic, or no. To a clinic's own software (an inbox made from its code), the link's whole address and when it ends.
 * To an app (SECURITY.md M-61), the address sealed to the drop box of the app's clinic the link is for (`sealToClinic`), so the app's server carries it
 * and only that clinic's reviewers open it, with when it ends (and, for a link made when an appointment was booked, when it opens and the appointment's time).
 */
export type InboxReply =
  | { v: 1; kind: 'link'; address: string; until: string }
  | { v: 2; kind: 'link'; clinic: string; dropbox_version: number; sealed_address: string; until: string; opens?: string; appointment?: string }
  | { v: 1; kind: 'declined' };

/** A drop box's key that the app's pinned key vouched for (`certifiedDropbox`): the only kind a link's address is sealed to. */
export interface CertifiedDropbox { readonly version: number; readonly public_key: string; readonly certified: true }

/**
 * The drop box's key Spine gave for one of the app's clinics, if the app's signing key the person's device pinned signed it for this app, clinic and
 * version (`core/src/dropbox-certificate.ts`; docs/clinic-backbone.md, "The drop box's keys"): Spine hands the key out, and a Spine server that meant
 * harm could hand out one of its own, which the app's key would not have signed. Null for a key with no certificate (made before), or one that does not check.
 */
export async function certifiedDropbox(pinnedSignKey: string, at: { app: string; clinic: string }, dropbox: { version: number; public_key: string; certificate?: string | null }): Promise<CertifiedDropbox | null> {
  const s = await sodium();
  if (typeof dropbox.certificate !== 'string' || !DROPBOX_CERTIFICATE.test(dropbox.certificate)) return null;
  try {
    const message = dropboxKeyMessage({ app: at.app, clinic: at.clinic, version: dropbox.version, public_key: dropbox.public_key });
    if (fromB64(s, dropbox.public_key).length !== s.crypto_box_PUBLICKEYBYTES) return null;
    if (!s.crypto_sign_verify_detached(fromB64(s, dropbox.certificate), s.from_string(message), fromB64(s, pinnedSignKey))) return null;
  } catch { return null; }
  // Never back to an older version than this browser took for the clinic: an older key, certified once, may be one a reviewer who left still holds.
  const seen = highestDropbox(at);
  if (seen !== null && dropbox.version < seen) return null;
  rememberDropbox(at, dropbox.version);
  return { version: dropbox.version, public_key: dropbox.public_key, certified: true };
}

/** The drop box's key the server gave for the clinic asked for, certified: null when the answer names another clinic (or none), or its key does not check. */
export async function clinicDropbox(pinnedSignKey: string, at: { app: string; clinic: string }, found: { clinic: { id: string }; dropbox: { version: number; public_key: string; certificate?: string | null } | null }): Promise<CertifiedDropbox | null> {
  if (found.clinic.id !== at.clinic || !found.dropbox) return null;
  return certifiedDropbox(pinnedSignKey, at, found.dropbox);
}

/** The highest version of each clinic's drop box this browser took, best effort (storage off: none, and every certified version is taken). */
const DROPBOX_VERSIONS = 'spine.dropbox-versions';
const dropboxSlot = (at: { app: string; clinic: string }) => `${at.app}/${at.clinic}`;
function highestDropbox(at: { app: string; clinic: string }): number | null {
  try { const v = (JSON.parse(localStorage.getItem(DROPBOX_VERSIONS) ?? '{}') as Record<string, number>)[dropboxSlot(at)]; return typeof v === 'number' ? v : null; } catch { return null; }
}
function rememberDropbox(at: { app: string; clinic: string }, version: number): void {
  try {
    const held = JSON.parse(localStorage.getItem(DROPBOX_VERSIONS) ?? '{}') as Record<string, number>;
    if ((held[dropboxSlot(at)] ?? 0) >= version) return;
    delete held[dropboxSlot(at)];
    localStorage.setItem(DROPBOX_VERSIONS, JSON.stringify(Object.fromEntries([...Object.entries(held), [dropboxSlot(at), version]].slice(-500))));
  } catch { /* storage off */ }
}

/** A link's address sealed to a clinic's drop box key (`crypto_box_seal`): only those who hold the drop box's private key of that version open it. */
export async function sealToClinic(address: string, dropbox: CertifiedDropbox): Promise<string> {
  const s = await sodium();
  return toB64(s, s.crypto_box_seal(s.from_string(address), fromB64(s, dropbox.public_key)));
}

/**
 * The app's signing key pinned for an inbox at once, when the app is registered with Spine and the person allows it: the first delivery has nothing to choose.
 * With the app's id, this browser also remembers the inbox as that app's, so a server that later drops the pin or the app cannot make it an inbox of no app here.
 */
export async function pinAppKey(unlocked: UnlockedKeys, inboxId: string, signKey: string, appId?: string): Promise<string> {
  const s = await sodium();
  if (appId) rememberAppInbox(inboxId, appId, signKey);
  return sealPin(unlocked.accountKey, pinContext(inboxId), fromB64(s, signKey));
}

export async function sealReply(privateKey: Uint8Array, clinicBoxKey: string, reply: InboxReply): Promise<string> {
  const s = await sodium();
  const nonce = s.randombytes_buf(s.crypto_box_NONCEBYTES);
  const boxed = s.crypto_box_easy(s.from_string(JSON.stringify(reply)), nonce, fromB64(s, clinicBoxKey), privateKey);
  const out = new Uint8Array(nonce.length + boxed.length);
  out.set(nonce, 0);
  out.set(boxed, nonce.length);
  return toB64(s, out);
}

/**
 * One thing a visit brought: a file, its record, or both; the record with the visit's title and date where it names none, and as its clinic the
 * sender's name (`sender`: the inbox's, which for an app is its reviewed name, not what the envelope calls itself). At most `VISIT_ITEMS`.
 */
export interface VisitItem { file: DeliveredFile | null; record: ClinicRecord | null }

export function visitItems(envelope: Extract<Envelope, { kind: 'visit' }>, sender: string): VisitItem[] {
  const { visit } = envelope;
  // The visit's own title, date and clinic name fill what a record leaves out, checked as the record's would be; one that does not check is left out.
  const filled = (r: ClinicRecord): ClinicRecord => {
    const one = (key: 'title' | 'date' | 'provider', value: string): Partial<ClinicRecord> => {
      if (r[key] !== undefined) return {};
      const p = parseClinicRecord({ [key]: key === 'date' ? value : value.slice(0, 200) });
      return p.ok ? { [key]: p.record[key] } : {};
    };
    return { ...r, ...one('title', visit.title), ...one('date', visit.date), ...one('provider', sender) };
  };
  return [
    ...visit.files.map(f => ({ file: f, record: f.record ? filled(f.record) : null })),
    ...(visit.records ?? []).map(r => ({ file: null, record: filled(r) })),
  ].slice(0, VISIT_ITEMS);
}

/** A record sent with no file, written out as text: the device makes its pages from it, so the visit has an original to look at, share and print. */
export function recordFile(record: ClinicRecord): File {
  return new File([clinicRecordText(record)], `${safeName(record.title ?? 'visit')}.txt`, { type: 'text/plain' });
}

const safeName = (name: string) => name.replace(/[/\\\u0000-\u001f]/g, '_').slice(0, 120) || 'document';

/** A delivered file as bytes, for the device to take in as an upload. */
export async function fileOf(f: DeliveredFile): Promise<File> {
  const s = await sodium();
  const bytes = fromB64(s, f.data);
  return new File([new Uint8Array(bytes)], safeName(f.name), { type: f.type || 'application/octet-stream' });
}
