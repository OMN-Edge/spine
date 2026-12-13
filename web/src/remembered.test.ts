import { describe, expect, it } from 'vitest';
import { requestOf, refusalTo } from './app-requests';
import { rememberable, rememberedRedirect, silentRequest } from './remembered';

/** A returning patient and an app that asks only who they are (SECURITY.md M-61). The addresses and values are invented. */
const CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
const BACK = 'https://clinic-app.example/after-spine';
const ask = (over: Record<string, string> = {}) => requestOf(`?${new URLSearchParams({ response_type: 'code', client_id: 'app-1', redirect_uri: BACK, scope: 'openid email', state: 's', nonce: 'n', code_challenge: CHALLENGE, code_challenge_method: 'S256', ...over })}`)!;
const sent: Array<Record<string, string>> = [];
const answering = (redirect: string) => async (body: Record<string, string>) => { sent.push(body); return { redirect }; };

describe('the window skipped for a returning patient', () => {
  it('is for a request of openid, email and the scope to send files alone, never for what the device must seal or a doctor to connect with', () => {
    expect(rememberable(ask())).toBe(true);
    expect(rememberable(ask({ scope: 'openid' }))).toBe(true);
    // Sending files seals nothing on the device (the patient's browser seals the file to the clinic's own key): it goes with the rest, where the server finds it allowed.
    for (const scope of ['openid upload', 'openid email upload']) expect(rememberable(ask({ scope })), scope).toBe(true);
    for (const scope of ['openid profile', 'openid email visits', 'openid health', 'openid links', 'openid practice', 'openid clinic', 'openid upload visits', 'openid upload profile']) expect(rememberable(ask({ scope })), scope).toBe(false);
    expect(rememberable(ask({ spine_doctor: 'abc123def4' }))).toBe(false);
  });

  it('is not for an app that asked for the window in so many words: prompt=login and prompt=consent show it', () => {
    for (const prompt of ['login', 'consent', 'select_account', 'login consent']) expect(rememberable(ask({ prompt })), prompt).toBe(false);
    for (const prompt of ['login', 'consent']) expect(rememberable(ask({ prompt, scope: 'openid upload' })), prompt).toBe(false);
    // An empty prompt is none at all.
    expect(rememberable(ask({ prompt: '' }))).toBe(true);
  });

  it('asks the server the same request it would answer with no window, and goes on with the code', async () => {
    sent.length = 0;
    const to = `${BACK}?code=${'c'.repeat(43)}&state=s&iss=https%3A%2F%2Fspine.test`;
    expect(await rememberedRedirect(ask(), answering(to))).toBe(to);
    expect(sent).toEqual([{ client_id: 'app-1', redirect_uri: BACK, response_type: 'code', scope: 'openid email', prompt: 'none', code_challenge: CHALLENGE, code_challenge_method: 'S256', state: 's', nonce: 'n' }]);
    expect(silentRequest(ask({ state: '' }))).toMatchObject({ state: '' });
  });

  it('shows the window when the server says it is needed: a first approval, a changed request, an ended one (login_required, consent_required)', async () => {
    for (const error of ['login_required', 'consent_required', 'invalid_request']) {
      expect(await rememberedRedirect(ask(), answering(`${BACK}?error=${error}&state=s&iss=https%3A%2F%2Fspine.test`)), error).toBeNull();
    }
  });

  it('shows the window when it could not be asked, and does not ask at all for what always needs it', async () => {
    expect(await rememberedRedirect(ask(), async () => { throw new Error('offline'); })).toBeNull();
    sent.length = 0;
    expect(await rememberedRedirect(ask({ scope: 'openid email visits' }), answering(`${BACK}?code=x`))).toBeNull();
    expect(await rememberedRedirect(ask({ spine_doctor: 'abc123def4' }), answering(`${BACK}?code=x`))).toBeNull();
    expect(sent).toEqual([]);
  });

  it('sends the person back with access_denied when they cancel, as when they decline', () => {
    expect(refusalTo(ask(), 'https://spine.test')).toBe(`${BACK}?error=access_denied&state=s&iss=https%3A%2F%2Fspine.test`);
  });
});
