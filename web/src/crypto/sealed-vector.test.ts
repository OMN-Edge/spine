import { describe, it, expect } from 'vitest';
import { fromB64, sodium } from './sodium.js';
import { openObject, openObjectNow, openProfileKey, openProfileRecord, unlockWithMaster, deriveFromPassword, type VaultKeyPayload } from './keys.js';

/**
 * What was sealed by an earlier build opens in this one: an account's keys, a person's key, an object and a person's record, made once with the code as
 * it was on 2026-12-06 and written down here. A change to how things are sealed or opened that would leave a vault unreadable fails here, where a test that
 * seals and opens with the same build would not notice.
 */
const WORDS = ['a', 'fixed', 'vector', 'password', '1'].join(' ');
const SEALED = {
  salt: 'sAwu_BCQvQIjQ2ri2SifvQ',
  master: 'pruqezB_ajfXeBoaTOwUuXpmfK49s1qu0smIb_zW7WApOxAaI0jIzZoCbAQDf2VUTxu_FUNdldnbL0IwGjDa9AR0H29mVUCM',
  recovery: '1pI6rvZNg6OzQI7xEZjQa8pc8VGJfGpcQXtw_4o26tdFzFcWhp614uWpQh_36cCiD_5gqi3eHYV9oRsM65BAkbge125nalzF',
  publicHalf: 'xbGKTNDnYck4GiPmIxIarbebOdE0T2nRtUDTrZYM_ko',
  privateHalf: 'zTY4ZfxmBm33TOIDYgOnuKubx2NQdwpqSbFK38lmiyB0ucl1evjfZIGOtxvBw0sGwD_o-VxcIkZXl74qH80a6uYzrDIFwqLE',
  person: 'SMVeesu2zPOsI0s3S4jCEYqVNUe7qqgu0PR4c8mzAq0d1qWpnAnvfogfgD20EieVvIyzHEIkn2SxhDHMFsjIB3TSoB15YR1k',
  object: 'ebIkQ9wlDgo1Ojhu8yZVwmVyNbH3VVLOAEwrIKsPSJS5ZH3pl_-EPZjtGrlErL74PDeYZUx35MhKgXOr0p7_QQ',
  objectWrap: 'Ev8OakZ67JfwqUPn-xyNA1sUSjQxuVIaUu-To4mWCKda3anpaSaLoufK846rcBEDRdnMaQaAusLclg8ejOKXTQ_UVinV4Mvk',
  record: 'eltXgI1aC1GPu-EwHXqRgAFK04fRF8mGZcdZcXoK53qlpdsZKxql8fdLOKV4Yu7ShVw0MwTx',
};
const payload = (): VaultKeyPayload => ({
  kdf_salt: SEALED.salt, kdf_params: { alg: 'argon2id13', ops: 2, memKiB: 19456 },
  wrapped_by_master: SEALED.master, wrapped_by_recovery: SEALED.recovery, public_key: SEALED.publicHalf, wrapped_private_key: SEALED.privateHalf,
});

describe('what an earlier build sealed', () => {
  it('opens: the account, the person, an object (waiting and at once) and the person\'s record', async () => {
    const s = await sodium();
    const { masterKey } = await deriveFromPassword(WORDS, SEALED.salt, payload().kdf_params);
    const unlocked = await unlockWithMaster(masterKey, payload());
    expect(s.to_base64(unlocked.publicKey, s.base64_variants.URLSAFE_NO_PADDING)).toBe(SEALED.publicHalf);
    const person = await openProfileKey(unlocked, 'profile-v', SEALED.person);
    const body = fromB64(s, SEALED.object);
    expect(new TextDecoder().decode(await openObject(person, 'bundle', 'object-v', body, SEALED.objectWrap))).toBe('sealed before the change');
    expect(new TextDecoder().decode(openObjectNow(person, 'bundle', 'object-v', body, SEALED.objectWrap))).toBe('sealed before the change');
    expect(new TextDecoder().decode(await openProfileRecord(person, 'profile-v', fromB64(s, SEALED.record)))).toBe('{"name":"Ana"}');
  });
});
