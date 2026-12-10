import { describe, it, expect } from 'vitest';
import { sodium, toB64, fromB64 } from './sodium';

/**
 * The keys of the clinic backbone as docs/clinic-backbone.md tells a clinic's app to make them (SECURITY.md M-62), played here from that page alone:
 * the clinic's key sealed to each member and every version of it to the recovery key; records sealed under it; a new version after someone is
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
  const unbox = (sealed: string, key: Uint8Array) => {
    const bytes = fromB64(s, sealed);
    return s.crypto_secretbox_open_easy(bytes.slice(s.crypto_secretbox_NONCEBYTES), bytes.slice(0, s.crypto_secretbox_NONCEBYTES), key);
  };
  return {
    s,
    member: () => s.crypto_box_keypair(),
    sealTo: (key: Uint8Array, publicKey: Uint8Array) => toB64(s, s.crypto_box_seal(key, publicKey)),
    openAs: (wrapped: string, pair: { publicKey: Uint8Array; privateKey: Uint8Array }) => s.crypto_box_seal_open(fromB64(s, wrapped), pair.publicKey, pair.privateKey),
    /** Every version so far, sealed to the recovery key. */
    recoveryOf: (versions: Record<number, Uint8Array>, recovery: Uint8Array) => secretbox(s.from_string(JSON.stringify(Object.fromEntries(Object.entries(versions).map(([v, k]) => [v, toB64(s, k)])))), recovery),
    recover: (sealed: string, recovery: Uint8Array) => Object.fromEntries(Object.entries(JSON.parse(s.to_string(unbox(sealed, recovery))) as Record<string, string>).map(([v, k]) => [Number(v), fromB64(s, k)])),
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
    // Set up: the clinic's key sealed to the owner and, as every version so far, to the recovery key.
    let recoveryWrapped = app.recoveryOf({ 1: k1 }, recovery);
    const toNurse = app.sealTo(k1, nurse.publicKey);
    expect(app.openAs(app.sealTo(k1, owner.publicKey), owner)).toEqual(k1);
    const chart = app.seal('Tooth 36: root canal, second session.', k1);
    expect(app.open(chart, app.openAs(toNurse, nurse))).toBe('Tooth 36: root canal, second session.');
    // The file id says nothing of the patient, and is the same each time for the same patient.
    expect(app.fileId('patient-0042', k1)).toBe(app.fileId('patient-0042', k1));
    expect(app.fileId('patient-0042', k1)).not.toContain('0042');
    // The receptionist is removed: a new version, sealed to those left and, with the first, to the recovery key.
    const k2 = s.crypto_secretbox_keygen();
    const toNurse2 = app.sealTo(k2, nurse.publicKey);
    recoveryWrapped = app.recoveryOf({ 1: k1, 2: k2 }, recovery);
    const plan = app.seal('Plan: crown in January.', k2);
    expect(() => app.openAs(toNurse2, receptionist)).toThrow();
    expect(() => app.open(plan, k1)).toThrow();
    expect(app.open(plan, app.openAs(toNurse2, nurse))).toBe('Plan: crown in January.');
    // Every device lost: the owner's new device opens every version with the printed recovery key, and nothing opens without it.
    const versions = app.recover(recoveryWrapped, recovery);
    expect(app.open(chart, versions[1])).toBe('Tooth 36: root canal, second session.');
    expect(app.open(plan, versions[2])).toBe('Plan: crown in January.');
    expect(() => app.recover(recoveryWrapped, s.randombytes_buf(32))).toThrow();
  });
});
