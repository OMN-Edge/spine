import type { FastifyReply, FastifyRequest } from 'fastify';

/**
 * Where a request that changes something may come from (SECURITY.md S-50). The session cookie is SameSite strict, but a sibling subdomain counts
 * as the same site, so a script on a sibling subdomain (one that is not the app's own) could make a request the cookie goes with. A browser says where a request came from (`Sec-Fetch-Site`, and `Origin`), and a state-changing
 * request to the API that did not come from the app's own origin is refused. A client that is not a browser sends neither header and is not a
 * way to use someone's cookie, so it is not asked. The payment provider's notification is its own, checked by its signature.
 */
const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);
const NOT_BROWSER_CALLS = new Set(['/api/billing/webhook', '/api/mcp']);
/**
 * A mail program's one-click unsubscribe (RFC 8058): it carries its own token, and all it can do is stop two mails. A clinic's software writing to
 * an inbox a patient connected (docs/integrations.md): it carries the inbox's token, sends no cookie, and may run in a page of another origin. A
 * clinic's app exchanging a sign-in code or asking who signed in ("Sign in with Spine", M-61): it carries the code with its PKCE verifier, or a token.
 * A clinic's app on the backbone (M-62): it carries a session token, never a cookie. The documentation's MCP server (`routes/developers.ts`): it reads
 * no cookie, changes nothing and answers the same to everyone.
 */
const NOT_BROWSER_PREFIXES = ['/api/mail/unsubscribe/', '/api/inbox/', '/api/oauth/token', '/api/oauth/userinfo', '/api/backbone/'];

export async function sameOriginOnly(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (SAFE.has(req.method)) return;
  // The route the request reached, not the address as it was written: the router reads `%61pi` as `api` (S-101). A request that reached none changes nothing.
  const path = req.routeOptions.url ?? '';
  if (!path.startsWith('/api/') || NOT_BROWSER_CALLS.has(path) || NOT_BROWSER_PREFIXES.some(p => path.startsWith(p))) return;
  const site = req.headers['sec-fetch-site'];
  if (typeof site === 'string') {
    if (site === 'same-origin' || site === 'none') return;
  } else {
    const origin = req.headers.origin;
    if (typeof origin !== 'string') return;
    try {
      if (new URL(origin).host === req.headers.host) return;
    } catch { /* `null`, or not an address: not the app's */ }
  }
  req.log.warn({ ip: req.ip, path, site: site ?? null }, 'a request that changes something came from another origin');
  return void reply.status(403).send({ error: 'this request did not come from the app', code: 'cross_site' });
}
