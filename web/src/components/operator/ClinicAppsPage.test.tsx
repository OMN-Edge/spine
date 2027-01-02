import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { I18nProvider } from '../../i18n';
import type { DeskApp } from '../../api/apps';
import { Waiting } from './ClinicAppsPage';

/** A clinic app as the support job sees it, drawn: who registered it, or that nobody has it since its developer's account was deleted and it can be given to an account. Names are invented. */
const app = (over: Partial<DeskApp> = {}): DeskApp => ({
  id: 'app-0000000000000000001', name: 'Clinica Exemplu', contact: 'dev@example.com', redirect_uris: ['https://clinic-app.example/back'], sign_key: 'sk', box_key: 'bk', confidential: true,
  state: 'open', review_note: null, created_at: '2026-12-01T09:00:00.000Z', updated_at: '2026-12-01T09:00:00.000Z', keys_changed_at: null, reviewed_at: '2026-12-01T10:00:00.000Z', has_sealed_keys: false,
  owner_email: 'dev@example.com', needs_developer: false, billing: null, ...over,
});
const text = (a: DeskApp) => renderToStaticMarkup(<I18nProvider><Waiting a={a} when="" onDone={() => undefined} /></I18nProvider>).replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/\s+/g, ' ');

describe('a clinic app on the support job’s page', () => {
  it('names who registered it, and offers no one to give it to', () => {
    expect(text(app())).toContain('Registered by dev@example.com');
    expect(text(app())).not.toContain('Give it to an account');
  });

  it('says nobody has it once its developer’s account was deleted, and offers to give it to an account', () => {
    const page = text(app({ owner_email: null, needs_developer: true }));
    expect(page).toContain('Nobody now: its developer’s account was deleted.');
    expect(page).toContain('Give it to an account');
    // Still open for its clinics and patients: it can be closed as before.
    expect(page).toContain('Close it, with a reason');
  });
});
