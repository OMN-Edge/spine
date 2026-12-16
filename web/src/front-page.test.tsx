import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { AuthContext, type AuthContextValue } from './auth';
import AuthCard from './components/AuthCard';
import { Actions, PublicPage, type PublicOptions } from './components/PublicPage';
import { I18nProvider } from './i18n';
import { SalBadge } from './components/SalBadge';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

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

describe('the SAL pictogram (ANPC Order 449/2022, art. 2)', () => {
  it('links ANPC\'s SAL page from ANPC\'s own image where a seller is named, and is absent where none is', () => {
    const seller = { name: 'Exemplu Soft SRL', ids: ['CIF 12345678'], address: null, contact: null };
    const shown = draw(false, <SalBadge operator={seller} />);
    expect(shown).toMatch(/<a href="https:\/\/reclamatiisal\.anpc\.ro"[^>]*rel="noopener noreferrer"[^>]*><img src="\/anpc-sal\.png" width="201" height="50" alt="ANPC: alternative dispute resolution"/);
    expect(draw(false, <SalBadge operator={null} />)).toBe('');
  });

  it('is ANPC\'s file, unchanged', () => {
    const png = fs.readFileSync(path.resolve(import.meta.dirname, '../public/anpc-sal.png'));
    expect(createHash('sha1').update(png).digest('hex')).toBe('cff06edeb530afa7ddf5fde0a23522acf1803901');
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([201, 50]);
  });
});
