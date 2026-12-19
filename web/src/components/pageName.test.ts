import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { PAGE_NAMES, pageName, screenFromPath } from './ChatProvider';

describe('pageName: what the chat says it is looking at', () => {
  it('names a page by its screen', () => {
    expect(pageName('trends', '/trends')).toBe('Trends');
    expect(pageName(screenFromPath('/emergency').page!)).toBe('Emergency card');
    expect(pageName(screenFromPath('/profiles').page!)).toBe('People');
    expect(pageName('other', '/somewhere-else')).toBe('Spine');
  });
});

describe('screenFromPath: the page the assistant is told', () => {
  it('tells every page of the signed-in app by its own name, none as "the app"', () => {
    const app = fs.readFileSync(path.resolve(__dirname, '../App.tsx'), 'utf8');
    // The routes the signed-in app draws (inside PrivateRoute); public pages have no assistant.
    const routes = [...app.matchAll(/<Route path="([^"]+)" element=\{<PrivateRoute/g)].map(m => m[1]);
    expect(routes.length).toBeGreaterThan(20);
    const told = routes.map(r => [r, screenFromPath(r.replace(/:\w+/g, 'x')).page] as const);
    const named = told.filter(([, page]) => page !== 'other').map(([r]) => r);
    // Pages a person passes through with nothing to ask about them yet (an invitation, the family offer, paying) may stay "the app". So do a
    // doctor's practice and connecting with one (docs/doctors.md): the assistant reads the person's own records, and nothing of a practice's
    // patients is told to it. And signing in to a clinic's app, the link for an appointment and registering an app (docs/integrations.md).
    const allowedOther = ['/invite', '/family', '/checkout', '/checkout/done', '/billing/returned', '/practice/*', '/dr/:slug/connect', '/connect-app', '/app-link', '/clinic-apps'];
    expect(told.filter(([r, page]) => page === 'other' && !allowedOther.includes(r))).toEqual([]);
    // Every page told is one the chat can name, and so one the core knows (its list is the same: core's screen test).
    for (const [, page] of told) expect(Object.keys(PAGE_NAMES)).toContain(page);
    expect(named).toContain('/reminders');
  });
});
