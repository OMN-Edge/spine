import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import Working from './Working';

/** The spinner over an erase sits under the password dialog: the erase asks for the password, and a dialog it covered left the screen spinning for good. */
describe('the screen shown while records are erased', () => {
  it('lies under a dialog', () => {
    const z = (html: string) => Number(/\bz-(\d+)\b/.exec(html)?.[1]);
    const dialog = readFileSync(new URL('./ReauthDialog.tsx', import.meta.url), 'utf8');
    expect(z(renderToStaticMarkup(<Working text="Erasing" />))).toBeLessThan(z(dialog));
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
