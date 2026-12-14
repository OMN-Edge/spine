import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { I18nProvider } from '../i18n';
import type { ImportReport } from '../api';
import ImportReports from './ImportReports';

/** What the Upload page says of a zip until it is ticked: a success as much as one with files left out, and, opened, what was left out or needs a look. */
const report = (over: Partial<ImportReport>): ImportReport => ({ id: 'r1', filename: 'arhiva.zip', kind: 'spine', summary: { restored: 4, duplicates: 2, failed: 0 }, items: [], created_at: '2026-12-14T10:00:00.000Z', ...over });
const draw = (reports: ImportReport[], openAtFirst = false) => renderToStaticMarkup(<I18nProvider><ImportReports reports={reports} onSeen={async () => undefined} openAtFirst={openAtFirst} /></I18nProvider>);
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/\s+/g, ' ');

describe('the report of a zip on the Upload page', () => {
  it('says a success, with nothing to open, and can be ticked away', () => {
    const html = draw([report({ summary: { restored: 4, duplicates: 0 }, items: [{ file: 'Analize.pdf', outcome: 'restored', documents: 4 }] })]);
    expect(text(html)).toContain('arhiva.zip is a Spine export: 4 restored, 0 already in your archive.');
    expect(html).not.toContain('aria-expanded');
    expect(text(html)).toContain('Seen: take this away');
    expect(html).toContain('type="checkbox"');
    expect(html).toContain('brand-50');
  });

  it('opens to what was left out and what needs a look, the zip’s own repeats and failures first, and says how many need a look', () => {
    const items: ImportReport['items'] = [
      { file: 'Analize.pdf', outcome: 'restored', documents: 2 },
      { file: 'Bilet.pdf', outcome: 'already', documents: 2 },
      { file: 'Analize (copie).pdf', outcome: 'repeated', documents: 2, also: 'Analize.pdf' },
      { file: 'Analize scanat.pdf', outcome: 'repeated', documents: 1, document: 'Hemoleucogramă', also: 'Analize.pdf' },
      { file: 'Reteta.pdf', outcome: 'failed', documents: 1 },
      { file: 'poza.heic', outcome: 'skipped', reason: 'not_pdf' },
    ];
    const closed = draw([report({ items })]);
    expect(text(closed)).toContain('3 things need a look.');
    expect(text(closed)).toContain('Show what was left out or needs a look (5)');
    expect(closed).toContain('aria-expanded="false"');
    expect(closed).toContain('amber-50');
    const lines = [...draw([report({ items })], true).matchAll(/<li[^>]*>(.*?)<\/li>/g)].map(m => text(m[1]!).trim());
    expect(lines).toEqual([
      'Reteta.pdf could not be restored.',
      'Analize (copie).pdf is the same file as Analize.pdf: it was left out. Check that nothing is missing.',
      '“Hemoleucogramă” in Analize scanat.pdf is also in Analize.pdf: one copy was kept. Check that nothing is missing.',
      'poza.heic was not added: it is not a document Spine reads.',
      'Bilet.pdf: its 2 documents are already in your archive, and your copies were kept.',
    ]);
  });

  it('keeps a zip refused as a whole, with why', () => {
    const html = draw([report({ kind: 'refused', filename: 'stricat.zip', summary: { reason: 'zip_unreadable' } })]);
    expect(text(html)).toContain('stricat.zip could not be opened as a ZIP.');
    expect(html).toContain('amber-50');
  });

  it('draws nothing when there is no report', () => {
    expect(draw([])).toBe('');
  });
});
