import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import Working from './Working';

/** The spinner over an erase sits under the password dialog: the erase asks for the password, and a dialog it covered left the screen spinning for good. */
describe('the screen shown while records are erased', () => {
  it('lies under a dialog', () => {
    // The password dialog is opened with showModal(), so it is in the browser's top layer, above anything a page draws whatever its z-index.
    const dialog = readFileSync(new URL('./ReauthDialog.tsx', import.meta.url), 'utf8');
    const modal = readFileSync(new URL('./Modal.tsx', import.meta.url), 'utf8');
    expect(dialog).toContain('<Modal ');
    expect(modal).toContain('showModal()');
    expect(renderToStaticMarkup(<Working text="Erasing" />)).not.toContain('<dialog');
  });

  it('is not shown before the password is asked for', () => {
    const page = readFileSync(new URL('./YourData.tsx', import.meta.url), 'utf8');
    for (const action of ['remove', 'wipe']) {
      const body = page.slice(page.indexOf(`const ${action} = async`), page.indexOf('};', page.indexOf(`const ${action} = async`)));
      expect(body.indexOf('typedLately()')).toBeGreaterThan(-1);
      expect(body.indexOf('typedLately()')).toBeLessThan(body.indexOf('setBusy(true)'));
    }
  });

  it('says how long it can take when there is a note, and nothing more when there is none', () => {
    expect(renderToStaticMarkup(<Working text="Making your export" note="A large archive can take a few minutes." />)).toContain('A large archive can take a few minutes.');
    expect(renderToStaticMarkup(<Working text="Erasing" />).match(/<p /g)).toHaveLength(1);
  });

  it('covers the export only after the password, and the sign-out for as long as it saves', () => {
    const page = readFileSync(new URL('./YourData.tsx', import.meta.url), 'utf8');
    const body = page.slice(page.indexOf('const exportEverything = async'), page.indexOf('const typedLately'));
    expect(body.indexOf('askForPassword()')).toBeGreaterThan(-1);
    expect(body.indexOf('askForPassword()')).toBeLessThan(body.indexOf('setExporting(true)'));
    expect(body).toMatch(/finally \{ setExporting\(false\); \}/);
    const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
    const logout = app.slice(app.indexOf('const logout = async'), app.indexOf('navigate(\'/login\')'));
    expect(logout.indexOf('setSigningOut(true)')).toBeLessThan(logout.indexOf('api.auth.logout'));
    // Every way out of a failed sign-out takes the cover away, so the question about unsaved changes and the failure line are seen.
    expect(logout.slice(logout.indexOf('catch (err)')).indexOf('setSigningOut(false)')).toBeLessThan(logout.slice(logout.indexOf('catch (err)')).indexOf('UnsavedChangesError'));
  });
});
