import { describe, it, expect } from 'vitest';
import { sodium, toB64, fromB64 } from './sodium';

/**
 * The keys of the clinic backbone as docs/clinic-backbone.md tells a clinic's app to make them (SECURITY.md M-62), played here from that page alone:
 * the clinic's key sealed to each member and each version of it to the recovery key's public half; records sealed under it; a new version after someone is
 * removed, which they cannot open; and the owner on a new device opening every version with the printed recovery key. Spine is not in this test:
 * the server only carries what is made here.
 */
async function clinicApp() {
  const s = await sodium();
  const secretbox = (plain: Uint8Array, key: Uint8Array) => {
    const nonce = s.randombytes_buf(s.crypto_secretbox_NONCEBYTES);
    const boxed = s.crypto_secretbox_easy(plain, nonce, key);
    const out = new Uint8Array(nonce.length + boxed.length);
    out.set(nonce, 0);
    out.set(boxed, nonce.length);
    return toB64(s, out);
  };
  const unbox = (sealed: string, key: Uint8Array): Uint8Array => {
    const bytes = fromB64(s, sealed);
    return s.crypto_secretbox_open_easy(bytes.slice(s.crypto_secretbox_NONCEBYTES), bytes.slice(0, s.crypto_secretbox_NONCEBYTES), key);
  };
  return {
    s,
    member: () => s.crypto_box_keypair(),
    sealTo: (key: Uint8Array, publicKey: Uint8Array) => toB64(s, s.crypto_box_seal(key, publicKey)),
    openAs: (wrapped: string, pair: { publicKey: Uint8Array; privateKey: Uint8Array }) => s.crypto_box_seal_open(fromB64(s, wrapped), pair.publicKey, pair.privateKey),
    /** The key pair the printed recovery key makes: its public half is what each version is sealed to, by anyone who makes one. */
    recoveryPair: (recovery: Uint8Array) => s.crypto_box_seed_keypair(recovery),
    seal: (text: string, key: Uint8Array) => secretbox(s.from_string(text), key),
    open: (sealed: string, key: Uint8Array) => s.to_string(unbox(sealed, key)),
    fileId: (patientId: string, key: Uint8Array) => toB64(s, s.crypto_generichash(32, s.from_string(patientId), key)).slice(0, 43),
  };
}

describe('the clinic backbone’s keys', () => {
  it('opens records for every member the key is sealed to, never for one removed, and every version again from the recovery key', async () => {
    const app = await clinicApp();
    const { s } = app;
    const k1 = s.crypto_secretbox_keygen();
    const recovery = s.randombytes_buf(32);
    const owner = app.member(), nurse = app.member(), receptionist = app.member();
    // Set up: the clinic's key sealed to the owner and to the recovery key's public half (version 1).
    const recoveryPublic = app.recoveryPair(recovery).publicKey;
    const recoveryWrapped: Record<number, string> = { 1: app.sealTo(k1, recoveryPublic) };
    const toNurse = app.sealTo(k1, nurse.publicKey);
    expect(app.openAs(app.sealTo(k1, owner.publicKey), owner)).toEqual(k1);
    const chart = app.seal('Tooth 36: root canal, second session.', k1);
    expect(app.open(chart, app.openAs(toNurse, nurse))).toBe('Tooth 36: root canal, second session.');
    // The file id says nothing of the patient, and is the same each time for the same patient: made with version 1, whatever the latest is.
    expect(app.fileId('patient-0042', k1)).toBe(app.fileId('patient-0042', k1));
    expect(app.fileId('patient-0042', k1)).not.toContain('0042');
    // The receptionist is removed: a new version, sealed to those left and to the recovery key's public half; an admin can do it without the
    // recovery key itself.
    const k2 = s.crypto_secretbox_keygen();
    const toNurse2 = app.sealTo(k2, nurse.publicKey);
    recoveryWrapped[2] = app.sealTo(k2, recoveryPublic);
    const plan = app.seal('Plan: crown in January.', k2);
    expect(() => app.openAs(toNurse2, receptionist)).toThrow();
    expect(() => app.open(plan, k1)).toThrow();
    expect(app.open(plan, app.openAs(toNurse2, nurse))).toBe('Plan: crown in January.');
    // Every device lost: the owner's new device opens every version with the printed recovery key, and nothing opens without it.
    const pair = app.recoveryPair(recovery);
    expect(app.open(chart, app.openAs(recoveryWrapped[1], pair))).toBe('Tooth 36: root canal, second session.');
    expect(app.open(plan, app.openAs(recoveryWrapped[2], pair))).toBe('Plan: crown in January.');
    expect(() => app.openAs(recoveryWrapped[2], app.recoveryPair(s.randombytes_buf(32)))).toThrow();
  });

  it('opens a care file for its care team alone, for the desk only with what was sealed to it, and for the clinic again from the recovery key', async () => {
    const app = await clinicApp();
    const { s } = app;
    const recovery = s.randombytes_buf(32);
    const recoveryPublic = app.recoveryPair(recovery).publicKey;
    const owner = app.member(), dentist = app.member(), other = app.member(), desk = app.member();
    // The desk makes the care file of a new patient: a key of its own, sealed to the dentist, the owner and the recovery key; it keeps none.
    const f1 = s.crypto_secretbox_keygen();
    const sealed = { dentist: app.sealTo(f1, dentist.publicKey), owner: app.sealTo(f1, owner.publicKey), recovery: app.sealTo(f1, recoveryPublic) };
    const chart = app.seal('{"kind":"tooth","tooth":26,"state":"root_canal","date":"2023-10-03"}', f1);
    expect(app.open(chart, app.openAs(sealed.dentist, dentist))).toContain('root_canal');
    expect(app.open(chart, app.openAs(sealed.owner, owner))).toContain('root_canal');
    for (const who of [other, desk]) for (const w of Object.values(sealed)) expect(() => app.openAs(w, who)).toThrow();
    // The desk asks and the dentist seals the key to it: it opens the chart; a new version made after it opens nothing for the desk.
    expect(app.open(chart, app.openAs(app.sealTo(app.openAs(sealed.dentist, dentist), desk.publicKey), desk))).toContain('tooth');
    const f2 = s.crypto_secretbox_keygen();
    const later = app.seal('{"kind":"tooth","tooth":26,"state":"crown"}', f2);
    expect(() => app.open(later, f1)).toThrow();
    // Every device lost: the recovery key opens the care file's key too.
    expect(app.open(chart, app.openAs(sealed.recovery, app.recoveryPair(recovery)))).toContain('root_canal');
  });

  it('makes a patient’s key from the app’s half and Spine’s, as step 11 says, and opens their copy with it on any device and with neither half alone', async () => {
    const { s } = await clinicApp();
    const enc = (text: string) => new TextEncoder().encode(text);
    // The app's patient key root (in its settings, never its database) and Spine's share for the label: both made up here.
    const root = s.randombytes_buf(32);
    const share = s.randombytes_buf(32);
    const patientId = 'patient-0042';
    const label = toB64(s, s.crypto_generichash(32, enc(`spine-patient-label:v1:${patientId}`), root));
    const half = s.crypto_generichash(32, enc(`spine-patient-half:v1:${patientId}`), root);
    // The label is what Spine is told: 43 characters it takes, and nothing of the patient's id in it.
    expect(label).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(label).not.toContain(patientId);
    const keyOf = (a: Uint8Array, b: Uint8Array) => {
      const both = new Uint8Array(64);
      both.set(a, 0);
      both.set(b, 32);
      return s.crypto_box_seed_keypair(s.crypto_generichash(32, enc('spine-patient-key'), both));
    };
    const pair = keyOf(half, share);
    // The same key at every sign-in, on any device: the care team seals the copy to its public half, and the patient's browser opens it.
    const again = keyOf(s.crypto_generichash(32, enc(`spine-patient-half:v1:${patientId}`), root), share);
    expect(toB64(s, again.publicKey)).toBe(toB64(s, pair.publicKey));
    const copy = enc(JSON.stringify({ clinic: 'clinic-1', file: 'care-1', copy: 'copy-1', teeth: { 36: 'crown' } }));
    const sealed = s.crypto_box_seal(copy, pair.publicKey);
    expect(new TextDecoder().decode(s.crypto_box_seal_open(sealed, again.publicKey, again.privateKey))).toContain('crown');
    // Without Spine's half (another share, or none kept), and without the app's (another root), the key is another one, and opens nothing.
    for (const other of [keyOf(half, s.randombytes_buf(32)), keyOf(s.randombytes_buf(32), share)]) {
      expect(() => s.crypto_box_seal_open(sealed, other.publicKey, other.privateKey)).toThrow();
    }
    // Another patient of the same app has another label and another key.
    expect(toB64(s, s.crypto_generichash(32, enc('spine-patient-label:v1:patient-0043'), root))).not.toBe(label);
  });
});
