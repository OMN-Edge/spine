import { describe, it, expect } from 'vitest';
import { sodium, fromB64 } from './sodium';
import { newAppKeys, sealKeyFile, openKeyFile, keyFileText } from './apps';
import type { UnlockedKeys } from './keys';

/**
 * A clinic app's keys made on its owner's device (docs/integrations.md, step 1): the pairs work as the guide uses them (a visit signed, a box opened),
 * and the copy sealed under the account key opens for that account and that app only.
 */
const account = async (): Promise<UnlockedKeys> => { const s = await sodium(); const p = s.crypto_box_keypair(); return { accountKey: s.randombytes_buf(32), publicKey: p.publicKey, privateKey: p.privateKey }; };

describe('an app’s keys', () => {
  it('signs and opens as the guide says, and its sealed copy opens for its owner and that app only', async () => {
    const s = await sodium();
    const file = await newAppKeys('https://spine.example', 'Clinica Exemplu');
    const message = s.from_string('{"v":1,"kind":"visit"}');
    expect(s.crypto_sign_verify_detached(s.crypto_sign_detached(message, fromB64(s, file.sign.private)), message, fromB64(s, file.sign.public))).toBe(true);
    const sealed = s.crypto_box_seal(s.from_string('for the app'), fromB64(s, file.box.public));
    expect(s.to_string(s.crypto_box_seal_open(sealed, fromB64(s, file.box.public), fromB64(s, file.box.private)))).toBe('for the app');
    expect(JSON.parse(keyFileText(file))).toMatchObject({ kind: 'spine-app-keys', app: 'Clinica Exemplu', sign: file.sign });

    const owner = await account();
    const copy = await sealKeyFile(owner, 'app-1', file);
    expect(copy).not.toContain(file.sign.private);
    expect(await openKeyFile(owner, 'app-1', copy)).toEqual(file);
    expect(await openKeyFile(owner, 'app-2', copy)).toBeNull();
    expect(await openKeyFile(await account(), 'app-1', copy)).toBeNull();
  });
});
