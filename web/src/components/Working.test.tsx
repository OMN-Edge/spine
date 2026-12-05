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
});
