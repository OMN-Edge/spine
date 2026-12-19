import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import type { ClinicApp } from '../api';
import { ClinicAppsList } from './ClinicAppsCard';
import { formOpen } from '../pages/ClinicApps';

const app = (name: string, state: ClinicApp['state']) => ({ id: name, name, state }) as ClinicApp;
const draw = (apps: ClinicApp[]) => renderToStaticMarkup(<MemoryRouter><ClinicAppsList apps={apps} t={s => s} /></MemoryRouter>);

/** A developer found their apps only through a line inside another card (the review of 2026-12-11). */
describe('the clinic apps card on the account page', () => {
  it('lists each app with its state and leads to the page, for someone who registered one', () => {
    const html = draw([app('Clinica Exemplu', 'open'), app('Cabinet Exemplu', 'review')]);
    expect(html).toContain('Clinica Exemplu');
    expect(html).toContain('Open: people can sign in to it');
    expect(html).toContain('Waiting for a person at Spine');
    expect(html).toContain('href="/clinic-apps"');
  });

  it('is not drawn for someone with no app', () => {
    expect(draw([])).toBe('');
  });

  it('sits above the Administration card', () => {
    expect(readFileSync(new URL('../pages/Account.tsx', import.meta.url), 'utf8')).toMatch(/<ClinicAppsCard \/>\s*<AdministrationCard \/>/);
  });
});

describe('the registration form on the apps’ page', () => {
  it('is open for someone with no app, and behind "Register another app" for someone who has one', () => {
    expect(formOpen(0, false)).toBe(true);
    expect(formOpen(1, false)).toBe(false);
    expect(formOpen(1, true)).toBe(true);
  });
});
