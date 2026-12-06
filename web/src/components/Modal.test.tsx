import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import Modal from './Modal';

const source = (file: string) => readFileSync(join(__dirname, file), 'utf8');

/** A dialog is the browser's own, so Escape, the focus kept inside and given back, and the page behind made inert are the browser's (the review of 2026-12-06). */
describe('a dialog over the page', () => {
  it('is a <dialog> named by its heading, or by a label where it has none', () => {
    const named = renderToStaticMarkup(<Modal onClose={() => undefined} labelledBy="t"><h2 id="t">Confirm it is you</h2></Modal>);
    expect(named).toMatch(/^<dialog[^>]*role="dialog"[^>]*aria-labelledby="t"/);
    expect(renderToStaticMarkup(<Modal onClose={() => undefined} label="Corners"><p /></Modal>)).toContain('aria-label="Corners"');
  });

  it('is what the upgrade, the password asked again and the corners of a photo are drawn in (they were a <div> with no Escape, no focus kept, and the password’s had no name)', () => {
    for (const file of ['UpgradeDialog.tsx', 'ReauthDialog.tsx', '../pages/Scan.tsx']) {
      expect(source(file), file).toContain('<Modal ');
      expect(source(file), file).not.toContain('role="dialog"');
    }
    expect(source('ReauthDialog.tsx')).toMatch(/labelledBy="reauth-title"[\s\S]*<h2 id="reauth-title"/);
  });
});
