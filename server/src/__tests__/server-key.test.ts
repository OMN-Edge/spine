import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDecipheriv, createHmac, hkdfSync } from 'node:crypto';
import { serverKey, serverMac, signedId } from '../config.js';
import { unsubscribeToken, userOfUnsubscribeToken } from '../lifecycle.js';
import { inviteToken, inviterOf } from '../plans/invitations.js';
import { encryptSecret, hashEmailCode } from '../identity/index.js';
import { pretendSalt } from '../vault-keys.js';
import { testSecret } from './helpers/secrets.js';
import { appSecret } from '../apps/events.js';

/**
 * Every key and signed token made from SESSION_SECRET is made in one place now (`serverKey`, `serverMac`, `signedId` in config.ts), where each
 * had its own copy of the derivation. The links already in people's mail, the TOTP secrets already sealed and the invoice links already handed
 * out must stay good: each derivation as it was is written out here and must give the same bytes.
 */
const SECRET = testSecret('server-key');
let saved: string | undefined;
beforeEach(() => { saved = process.env.SESSION_SECRET; process.env.SESSION_SECRET = SECRET; });
afterEach(() => { if (saved === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = saved; });

const hmac = (message: string) => createHmac('sha256', SECRET).update(message, 'utf8').digest();

describe('keys made from the server secret', () => {
  it('make the same tokens as before, for each purpose, and read them back', () => {
    const user = 'b6f3c1e2-0000-4000-8000-00000000abcd';
    const oldUnsubscribe = `${user}.${hmac(`unsubscribe\0${user}`).toString('hex').slice(0, 32)}`;
    expect(unsubscribeToken(user)).toBe(oldUnsubscribe);
    expect(userOfUnsubscribeToken(oldUnsubscribe)).toBe(user);

    const oldInvite = `${user}.${hmac(`invite\0${user}`).toString('hex').slice(0, 24)}`;
    expect(inviteToken(user)).toBe(oldInvite);
    expect(inviterOf(oldInvite)).toBe(user);

    expect(hashEmailCode(user, '123456')).toBe(hmac(`email-2fa\0${user}\u0000123456`).toString('hex'));
    expect(pretendSalt('someone@example.com')).toBe(hmac('spine-kdf-salt:someone@example.com').subarray(0, 16).toString('base64url'));
    expect(serverKey('invoice-pdf-links').equals(hmac('spine-invoice-pdf-links'))).toBe(true);
    // The key billing's own numbering signs its links with where e-Factura is off: nothing is sealed with it and its links last minutes, so it was renamed with billing's separation.
    expect(serverKey('billing-links').equals(hmac('spine-billing-links'))).toBe(true);
  });

  it('seal a TOTP secret under the key it was sealed under before', () => {
    const user = 'u-totp';
    const sealed = encryptSecret(user, Buffer.from('a twenty-byte secret'));
    const raw = Buffer.from(sealed.slice(3), 'base64');
    const oldKey = Buffer.from(hkdfSync('sha256', SECRET, 'spine', 'spine totp secret v1', 32));
    const decipher = createDecipheriv('aes-256-gcm', oldKey, raw.subarray(0, 12));
    decipher.setAAD(Buffer.from(user));
    decipher.setAuthTag(raw.subarray(12, 28));
    expect(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString()).toBe('a twenty-byte secret');
  });

  it('refuse to sign anything without the secret, where an empty key would have signed what anyone could forge', () => {
    delete process.env.SESSION_SECRET;
    expect(() => unsubscribeToken('u1')).toThrow('SESSION_SECRET is not set');
    expect(() => inviterOf('u1.abc')).toThrow('SESSION_SECRET is not set');
    expect(() => serverKey('totp')).toThrow('SESSION_SECRET is not set');
    expect(() => serverMac(['x'])).toThrow('SESSION_SECRET is not set');
  });

  it('make no app identifier without a secret: the hourly job, which never runs loadConfig, cannot make subjects with an empty key', () => {
    expect(() => appSecret({})).toThrow('neither SPINE_OIDC_SECRET nor SESSION_SECRET is set');
    expect(() => appSecret({ SPINE_OIDC_SECRET: '', SESSION_SECRET: '' })).toThrow('neither SPINE_OIDC_SECRET nor SESSION_SECRET is set');
    expect(appSecret({ SESSION_SECRET: SECRET })).toBe(SECRET);
    const oidc = testSecret('oidc');
    expect(appSecret({ SPINE_OIDC_SECRET: oidc, SESSION_SECRET: SECRET })).toBe(oidc);
  });

  it('a token for one purpose is not good for another', () => {
    const a = signedId('unsubscribe', 32, 200);
    const b = signedId('invite', 32, 200);
    expect(b.read(a.make('u1'))).toBeNull();
    expect(a.read(a.make('u1'))).toBe('u1');
    expect(a.read(`${a.make('u1')}x`)).toBeNull();
    expect(a.read('x'.repeat(201))).toBeNull();
  });
});
