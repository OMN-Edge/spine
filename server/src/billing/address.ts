/** The names of this machine that the service's client takes over plain http: an address it would refuse on every call is not one to start with. */
const LOCAL: ReadonlySet<string> = new Set(['localhost', '127.0.0.1']);

/** Whether an address may be called, or a browser sent to: https, or http to this machine (a test copy), and no name or password in it. */
export const isSafeAddress = (url: URL): boolean => (url.protocol === 'https:' || (url.protocol === 'http:' && LOCAL.has(url.hostname))) && url.username === '' && url.password === '';

/**
 * An address out of the billing service's answer, before a browser is sent there. Which host it is on is not checked: the service promises none, and a card is changed or a payment
 * confirmed on the payment provider's own page. Throws where it is no web address, which a route answers as it does no answer at all.
 */
export function pageAddress(raw: unknown): string {
  let url: URL | null = null;
  try { url = new URL(String(raw)); } catch { /* said below */ }
  if (!url || !isSafeAddress(url)) throw new Error('billing answered with an address that is not https');
  return url.href;
}
