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
    expect(text(html)).toContain('arhiva.zip is a Spine export: 4 documents restored.');
    expect(text(html)).not.toContain('0 already');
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
      'Reteta.pdf could not be restored. Try it again from its row below, or add the ZIP again.',
      'Analize (copie).pdf is the same file as Analize.pdf: it was left out. Check that nothing is missing.',
      '“Hemoleucogramă” in Analize scanat.pdf is also in Analize.pdf: one copy was kept. Check that nothing is missing.',
      'poza.heic was not added: it is not a document Spine reads.',
      'Bilet.pdf: its 2 documents are already in your archive, and your copies were kept.',
    ]);
  });

  it('keeps a zip refused as a whole, with why', () => {
    const html = draw([report({ kind: 'refused', filename: 'stricat.zip', summary: { reason: 'zip_unreadable' } })]);
    expect(text(html)).toContain('stricat.zip could not be opened as a ZIP: it may be damaged. Make the ZIP again and add it here.');
    expect(html).toContain('amber-50');
  });

  it('says that a file could not be restored above the list, not only in it', () => {
    const html = draw([report({ summary: { restored: 9, duplicates: 2, failed: 1 }, items: [{ file: 'Reteta.pdf', outcome: 'failed' }] })]);
    expect(text(html)).toContain('arhiva.zip is a Spine export: 9 documents restored, 2 already in your archive. Your copies of those were kept as they are. One file could not be restored.');
  });

  it('counts the files that could not be restored, not their documents', () => {
    const html = draw([report({ summary: { restored: 4, failed: 3 }, items: [{ file: 'Reteta.pdf', outcome: 'failed', documents: 2 }, { file: 'Lipsa.pdf', outcome: 'skipped', reason: 'export_file_missing', documents: 1 }] })]);
    expect(text(html)).toContain('2 files could not be restored.');
    expect(text(html)).not.toContain('3 files');
  });

  it('counts files a plain zip had too many to look at as needing a look, first in the list, and leaves out the counts that are zero', () => {
    const items: ImportReport['items'] = [
      { file: 'Thumbs.db', outcome: 'skipped', reason: 'not_pdf' },
      { file: null, outcome: 'skipped', reason: 'too_many_files', documents: 14 },
    ];
    const html = draw([report({ kind: 'plain', filename: 'scanari.zip', summary: { accepted: 500, duplicates: 0, refused: 15 }, items })], true);
    expect(text(html)).toContain('scanari.zip: 500 files added, 15 skipped.');
    expect(text(html)).toContain('One thing needs a look.');
    expect(html).toContain('amber-50');
    const lines = [...html.matchAll(/<li[^>]*>(.*?)<\/li>/g)].map(m => text(m[1]!).trim());
    expect(lines[0]).toBe('14 more files were not looked at: there were too many for one ZIP. Add them in another ZIP.');
  });

  it('draws nothing when there is no report', () => {
    expect(draw([])).toBe('');
  });
});
