import { describe, expect, it } from 'vitest';
import { backTo, linkRequestOf, refusalTo, requestOf, windowOf } from './app-requests';

/** What a clinic's app may ask in an address, read as docs/integrations.md says (SECURITY.md M-61). The addresses are invented. */
const CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
const BACK = 'https://clinic-app.example/after-spine';

describe('what a clinic’s app asks', () => {
  it('reads a sign-in only with a code, PKCE S256, openid and known scopes', () => {
    const q = (over: Record<string, string>) => `?${new URLSearchParams({ response_type: 'code', client_id: 'app-1', redirect_uri: BACK, scope: 'openid email visits', state: 's', code_challenge: CHALLENGE, code_challenge_method: 'S256', ...over })}`;
    expect(requestOf(q({}))).toMatchObject({ client_id: 'app-1', scope: ['openid', 'email', 'visits'], state: 's', doctor: null });
    expect(requestOf(q({ code_challenge_method: 'plain' }))).toBeNull();
    expect(requestOf(q({ scope: 'email' }))).toBeNull();
    expect(requestOf(q({ scope: 'openid records' }))).toBeNull();
    expect(requestOf(q({ response_type: 'token' }))).toBeNull();
    expect(requestOf(q({ spine_doctor: 'abc123def4' }))?.doctor).toBe('abc123def4');
    expect(requestOf(q({ spine_doctor: '../x' }))?.doctor).toBeNull();
    expect(refusalTo(requestOf(q({}))!, 'https://spine.test')).toBe(`${BACK}?error=access_denied&state=s&iss=https%3A%2F%2Fspine.test`);
  });

  it('reads an appointment from now to thirty days on, opens the link two hours before and ends it two hours after', () => {
    const now = Date.parse('2026-12-10T08:00:00Z');
    const q = (over: Record<string, string>) => `?${new URLSearchParams({ client_id: 'app-1', redirect_uri: BACK, state: 's', starts_at: '2026-12-17T10:00:00Z', ends_at: '2026-12-17T11:00:00Z', ...over })}`;
    const r = linkRequestOf(q({}), now)!;
    expect(windowOf(r, now)).toEqual({ opens: new Date('2026-12-17T08:00:00Z'), until: new Date('2026-12-17T13:00:00Z') });
    // Within the next two hours it opens at once.
    const soon = linkRequestOf(q({ starts_at: '2026-12-10T09:00:00Z', ends_at: '2026-12-10T09:30:00Z' }), now)!;
    expect(windowOf(soon, now).opens).toBeNull();
    expect(linkRequestOf(q({ starts_at: '2027-02-01T10:00:00Z', ends_at: '2027-02-01T11:00:00Z' }), now)).toBeNull();
    expect(linkRequestOf(q({ ends_at: '2026-12-18T11:00:00Z' }), now)).toBeNull();
    expect(linkRequestOf(q({ starts_at: 'next week' }), now)).toBeNull();
    // A time with no zone would be read in the browser's own zone: refused, as is one with no end.
    expect(linkRequestOf(q({ starts_at: '2026-12-17T10:00:00', ends_at: '2026-12-17T11:00:00' }), now)).toBeNull();
    expect(linkRequestOf(`?${new URLSearchParams({ client_id: 'app-1', redirect_uri: BACK, starts_at: '2026-12-17T10:00:00Z' })}`, now)).toBeNull();
    // Thirty days on is still read; thirty and a half is not.
    expect(linkRequestOf(q({ starts_at: '2027-01-09T07:00:00Z', ends_at: '2027-01-09T08:00:00Z' }), now)).not.toBeNull();
    expect(linkRequestOf(q({ starts_at: '2027-01-09T21:00:00Z', ends_at: '2027-01-09T22:00:00Z' }), now)).toBeNull();
    expect(linkRequestOf(q({ starts_at: '2026-12-17T12:00:00+02:00', ends_at: '2026-12-17T13:00:00+02:00' }), now)?.starts.toISOString()).toBe('2026-12-17T10:00:00.000Z');
    // The answer goes after the `#`, so no server's log holds it.
    expect(backTo(r, { sealed: 'abc' })).toBe(`${BACK}#spine_link=abc&state=s`);
    expect(backTo(r, { refused: true })).toBe(`${BACK}#error=access_denied&state=s`);
  });
});
