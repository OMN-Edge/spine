import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { CodeStep } from './Login';
import { CheckYourMail } from './Register';
import { VerifyCard } from './Verify';

Object.assign(globalThis, {
  document: { documentElement: { getAttribute: () => null } },
  window: { matchMedia: () => ({ matches: false }), location: { search: '' } },
});
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/\s+/g, ' ').trim();

/** The screen after an account is asked for: what was sent and what happens next, true for this instance's way of giving accounts. */
describe('the screen after signing up', () => {
  const draw = (approval: boolean, mailer = true, resent = false) =>
    text(renderToStaticMarkup(<CheckYourMail email="ana@example.org" approval={approval} mailer={mailer} onResend={() => undefined} resent={resent} problem="" />));

  it('stays conditional about the address, as the server\'s answer is (M-6), and names the two steps left', () => {
    const shown = draw(false);
    expect(shown).toContain('If ana@example.org can receive mail, a link to confirm it is on its way.');
    expect(shown).toContain('You open the link. It works for 24 hours.');
    expect(shown).toContain('You sign in.');
    expect(shown).not.toContain('approve');
    expect(shown).toContain('Send the link again');
  });

  it('adds the approval as a step where accounts are approved, and promises no time for it', () => {
    const shown = draw(true);
    expect(shown).toContain('We approve your request and write to you when your account is ready.');
    expect(shown.indexOf('You open the link')).toBeLessThan(shown.indexOf('We approve your request'));
    expect(shown.indexOf('We approve your request')).toBeLessThan(shown.indexOf('You sign in.'));
    expect(shown.replace('It works for 24 hours.', '')).not.toMatch(/\b(hours?|days?|soon|shortly|within)\b/i);
  });

  it('speaks of no link and no message where the instance sends no mail', () => {
    const shown = draw(true, false);
    expect(shown).toBe('Your account request is in. It can be used once the administrator has approved it.');
  });

  it('says a second link is on its way and what to do if it does not come', () => {
    expect(draw(false, true, true)).toContain('Nothing after a few minutes? Ask for another.');
  });
});

describe('the page a confirmation link opens', () => {
  const draw = (state: 'working' | 'done' | 'waiting' | 'failed', error = '') => renderToStaticMarkup(<MemoryRouter><VerifyCard state={state} error={error} /></MemoryRouter>);

  it('offers signing in once the address is confirmed', () => {
    const html = draw('done');
    expect(text(html)).toContain('Your address is confirmed');
    expect(html).toMatch(/<a[^>]*href="\/login"[^>]*>Sign in<\/a>/);
  });

  it('offers no sign-in to an account that is not approved yet, and says what happens instead', () => {
    const html = draw('waiting');
    expect(text(html)).toContain('Your address is confirmed');
    expect(text(html)).toContain('Your request is waiting for approval. We will write to you when your account is ready; there is nothing more to do until then.');
    expect(html).not.toContain('href="/login"');
  });

  it('says what is wrong with a link that failed, and where to go', () => {
    const html = draw('failed', 'This link does not work any more: it was used, or it is more than 24 hours old. If you cannot sign in, sign up again to get a new one.');
    expect(text(html)).toContain('Confirm your email');
    expect(text(html)).toContain('This link does not work any more');
    expect(html).toContain('href="/login"');
  });
});

/** The second step of signing in: a code from the mail or from an authenticator, with a way to another code and a way back. */
describe('the screen that asks for a sign-in code', () => {
  const draw = (byMail: boolean, newCode = false) =>
    renderToStaticMarkup(<MemoryRouter><CodeStep byMail={byMail} code="" onCode={() => undefined} onSubmit={() => undefined} onNewCode={() => undefined} onBack={() => undefined} newCode={newCode} error="" /></MemoryRouter>);

  it('names a mailed code as its mail does, and offers a new one and a way back to the first step', () => {
    const html = draw(true);
    expect(text(html)).toContain('Your sign-in code');
    expect(html).toMatch(/<label for="[^"]+"[^>]*>Code<\/label>/);
    expect(html).toMatch(/<button type="button"[^>]*>Send a new code<\/button>/);
    expect(html).toMatch(/<button type="button"[^>]*>Use another account<\/button>/);
  });

  it('offers no account from here: the person is half way into theirs', () => {
    expect(draw(true)).not.toContain('href="/register"');
    expect(text(draw(true))).not.toContain('No account?');
  });

  it('says a new code is on its way and that the earlier one is spent', () => {
    expect(text(draw(true, true))).toContain('A new code is on its way. The earlier one no longer works.');
  });

  it('sends no code for an authenticator, whose codes are made on the phone', () => {
    const html = draw(false);
    expect(text(html)).not.toContain('Send a new code');
    expect(html).toMatch(/<button type="button"[^>]*>Use another account<\/button>/);
  });
});
