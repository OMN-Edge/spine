import { describe, expect, it } from 'vitest';
import { answerSilent, withoutNone } from './silent-answer';

/**
 * What the page does with the server's answer to a request for no window (docs/integrations.md, "Signing in again without the window"): go to the app's
 * address when it is a web address, fall back to the window when the answer could not be had, and say it cannot answer only when Spine knows no such app.
 * The addresses are invented.
 */
const BACK = 'https://clinic-app.example/after-spine';
const SEARCH = `?${new URLSearchParams({ response_type: 'code', client_id: 'app-1', redirect_uri: BACK, scope: 'openid email', prompt: 'none', state: 's', code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM', code_challenge_method: 'S256' })}`;
const rejecting = (status: number) => async () => { throw Object.assign(new Error('refused'), { status }); };

describe('the answer to a request for no window', () => {
  it('goes to the address the server gives, a web address', async () => {
    expect(await answerSilent(SEARCH, async () => ({ redirect: `${BACK}?code=x&state=s` }))).toEqual({ go: `${BACK}?code=x&state=s` });
    expect(await answerSilent(SEARCH, async () => ({ redirect: 'http://localhost:4000/back?error=login_required' }))).toEqual({ go: 'http://localhost:4000/back?error=login_required' });
  });

  it('shows the plain failure, and goes nowhere, for an answer that is not an address to go back to', async () => {
    for (const redirect of [undefined, null, 5, '', 'not a url', 'javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'ftp://clinic-app.example/x']) {
      expect(await answerSilent(SEARCH, async () => ({ redirect })), String(redirect)).toEqual({ failed: true });
    }
    expect(await answerSilent(SEARCH, async () => ({}))).toEqual({ failed: true });
    expect(await answerSilent(SEARCH, async () => undefined as never)).toEqual({ failed: true });
  });

  it('shows the plain failure when Spine knows no such app or address (404): there is nowhere to go back to', async () => {
    expect(await answerSilent(SEARCH, rejecting(404))).toEqual({ failed: true });
  });

  it('falls back to the window, the same request without prompt=none, when the answer could not be had: the route\'s limit, the network, an answer that is not JSON', async () => {
    const normal = withoutNone(SEARCH);
    for (const status of [429, 500, 502, 401]) expect(await answerSilent(SEARCH, rejecting(status)), String(status)).toEqual({ normal });
    expect(await answerSilent(SEARCH, async () => { throw new TypeError('Failed to fetch'); })).toEqual({ normal });
    expect(await answerSilent(SEARCH, async () => { throw new SyntaxError('Unexpected token <'); })).toEqual({ normal });
    expect(normal.startsWith('/connect-app?')).toBe(true);
    expect(new URLSearchParams(normal.slice('/connect-app?'.length)).get('prompt')).toBeNull();
  });

  it('hands the server the request as it was sent', async () => {
    let sent: Record<string, string> = {};
    await answerSilent(SEARCH, async body => { sent = body; return { redirect: BACK }; });
    expect(sent).toMatchObject({ client_id: 'app-1', redirect_uri: BACK, scope: 'openid email', prompt: 'none', state: 's', code_challenge_method: 'S256' });
  });
});

describe('the request without prompt=none', () => {
  it('keeps every other parameter, and any other prompt value', () => {
    const q = (s: string) => new URLSearchParams(s.slice('/connect-app?'.length));
    expect(q(withoutNone(SEARCH)).get('state')).toBe('s');
    expect(q(withoutNone(SEARCH)).get('redirect_uri')).toBe(BACK);
    expect(q(withoutNone(`${SEARCH}&x=1`.replace('prompt=none', 'prompt=none+consent'))).get('prompt')).toBe('consent');
  });
});
