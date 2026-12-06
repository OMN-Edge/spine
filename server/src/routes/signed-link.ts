import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * A link to one of Spine's own files that lasts a while (an invoice's PDF, `routes/billing.ts`): `<expires>.<signature>`, the signature an HMAC of the file's id and the expiry with a
 * key of the server's, so only a request the server answered can have made it, and it says nothing once it has expired.
 */
export function signedLink(key: Buffer, id: string, now: Date, ttlMs = 10 * 60_000): string {
  const expires = now.getTime() + ttlMs;
  return `${expires}.${createHmac('sha256', key).update(`pdf:${id}:${expires}`).digest('base64url')}`;
}

export function linkIsValid(key: Buffer, id: string, token: string, now: Date): boolean {
  const [expires, signature] = token.split('.');
  if (!expires || !signature || !/^\d+$/.test(expires) || Number(expires) < now.getTime()) return false;
  const want = createHmac('sha256', key).update(`pdf:${id}:${expires}`).digest();
  const got = Buffer.from(signature, 'base64url');
  return got.length === want.length && timingSafeEqual(got, want);
}
