import { createHmac, createPrivateKey, createPublicKey, diffieHellman, timingSafeEqual } from 'node:crypto';
import { serverMac } from '../config.js';
import { newChallenge, takeChallenge } from './challenge.js';

/**
 * How an owner who lost every way in proves they hold the clinic's printed recovery key (docs/clinic-backbone.md, SECURITY.md **M-62**), which Spine has only the public half of. Spine gives
 * a public key made for this one try; the owner's page makes the secret it shares with the printed key's private half, and with it signs the try, the clinic, the member and the new public
 * key they will be known by. Spine makes the same secret from its side and compares. Nothing is kept between the two calls: the try's private key is made again from the challenge, which is
 * signed, lasts five minutes and is good once.
 */
const PKCS8 = Buffer.from('302e020100300506032b656e04220420', 'hex');
const SPKI = Buffer.from('302a300506032b656e032100', 'hex');
const privateOf = (challenge: string) => createPrivateKey({ key: Buffer.concat([PKCS8, serverMac(['clinic-recovery-try', challenge])]), format: 'der', type: 'pkcs8' });
const scope = (clinicId: string, memberId: string) => `${clinicId}:${memberId}`;

export function newRecoveryTry(clinicId: string, memberId: string, jkt: string): { challenge: string; public_key: string } {
  const challenge = newChallenge(scope(clinicId, memberId), 'recovery', jkt);
  const spki = createPublicKey(privateOf(challenge)).export({ format: 'der', type: 'spki' });
  return { challenge, public_key: spki.subarray(SPKI.length).toString('base64url') };
}

/** What the page signs, with HMAC-SHA-256 keyed by the shared secret. */
export const recoveryWords = (clinicId: string, memberId: string, challenge: string, newPublicKey: string): string => ['spine-recovery-proof', clinicId, memberId, challenge, newPublicKey].join('\n');

/** Whether `proof` was made with the private half of `recoveryKey`, for this try and this new public key; each try once, whatever it says. */
export async function recoveryProved(o: { clinicId: string; memberId: string; jkt: string; challenge: string; proof: string; newPublicKey: string; recoveryKey: string }): Promise<boolean> {
  if (!(await takeChallenge(o.challenge, scope(o.clinicId, o.memberId), 'recovery', o.jkt))) return false;
  let shared: Buffer;
  // A public half that gives no secret (an all-zero one) is refused by the library: nobody proves it.
  try { shared = diffieHellman({ privateKey: privateOf(o.challenge), publicKey: createPublicKey({ key: Buffer.concat([SPKI, Buffer.from(o.recoveryKey, 'base64url')]), format: 'der', type: 'spki' }) }); } catch { return false; }
  const right = createHmac('sha256', shared).update(recoveryWords(o.clinicId, o.memberId, o.challenge, o.newPublicKey)).digest();
  const sent = Buffer.from(o.proof, 'base64url');
  return sent.length === right.length && timingSafeEqual(sent, right);
}
