import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { AuthContext, type AuthContextValue } from './auth';
import AuthCard from './components/AuthCard';
import { Actions, PublicPage, type PublicOptions } from './components/PublicPage';
import { I18nProvider } from './i18n';

/** The way to the front page for someone signed in whose records are locked (the owner's finding): the logo led back to the password. */
Object.assign(globalThis, { document: { documentElement: { getAttribute: () => null } }, window: { matchMedia: () => ({ matches: false }), location: { search: '' } } });
const options: PublicOptions = { registration: 'open', instance: 'public', billing: false, waitlist: false };
const draw = (authenticated: boolean, what: React.ReactNode) => renderToStaticMarkup(
  <I18nProvider><MemoryRouter><AuthContext.Provider value={{ authenticated } as AuthContextValue}>{what}</AuthContext.Provider></MemoryRouter></I18nProvider>);

describe('the front page for someone signed in', () => {
  it('is where the logo of the password screen leads, without signing out', () => {
    expect(draw(true, <AuthCard title="Open your records">x</AuthCard>)).toMatch(/<a [^>]*aria-label="Home"[^>]*href="\/home"|<a [^>]*href="\/home"[^>]*aria-label="Home"/);
    expect(draw(false, <AuthCard title="Sign in">x</AuthCard>)).not.toContain('href="/home"');
  });

  it('offers their records and neither the sign-in nor the demo, and its logo stays on it', () => {
    const page = draw(true, <PublicPage options={options} rail={false}><Actions options={options} /></PublicPage>);
    expect(page).toContain('Open your records');
    expect(page).toContain('href="/home"');
    for (const no of ['Sign in', 'Try the demo', 'href="/login"', 'href="/register"']) expect(page).not.toContain(no);
    const visitor = draw(false, <PublicPage options={options} rail={false}><Actions options={options} /></PublicPage>);
    for (const yes of ['Sign in', 'Try the demo']) expect(visitor).toContain(yes);
    expect(visitor).not.toContain('Open your records');
  });
});
