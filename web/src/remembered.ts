import type { Request } from './app-requests';

/**
 * A returning patient, signed in: an app that asks for nothing but to know who they are and to take files they send for its staff to review (`openid`, `email`, `upload`), and that they already allowed, is answered with
 * no window (docs/integrations.md, "Signing in again without the window"; SECURITY.md **M-61**). Only the window is skipped, never the sealing: anything the
 * device must seal (a name, visits, a doctor to connect with) keeps it, and a scope the person has not allowed yet, and so does a first approval, a changed request and an ended one, and an app that asked
 * for it in so many words (`prompt=login`, `prompt=consent`: OpenID Connect Core 3.1.2.1). The server decides
 * whether the grant covers the request, by the same logic as for `prompt=none`; this asks it and goes on with a code, or shows the window.
 */
export const rememberable = (r: Request): boolean => r.prompt === undefined && r.doctor === null && r.scope.every(s => s === 'openid' || s === 'email' || s === 'upload');

/** The request as the silent route reads it: the same one, asked to be answered with no window. */
export function silentRequest(r: Request): Record<string, string> {
  return {
    client_id: r.client_id, redirect_uri: r.redirect_uri, response_type: 'code', scope: r.scope.join(' '), prompt: 'none', code_challenge: r.code_challenge, code_challenge_method: 'S256',
    ...(r.state !== undefined ? { state: r.state } : {}), ...(r.nonce !== undefined ? { nonce: r.nonce } : {}),
  };
}

/** Where to go back to, with the code, when the app may be answered with no window; null when the window is to be shown (anything else, or a failure: the window is always the way on). */
export async function rememberedRedirect(r: Request, silent: (body: Record<string, string>) => Promise<{ redirect: string }>): Promise<string | null> {
  if (!rememberable(r)) return null;
  try {
    const { redirect } = await silent(silentRequest(r));
    return new URL(redirect).searchParams.has('code') ? redirect : null;
  } catch {
    return null;
  }
}
