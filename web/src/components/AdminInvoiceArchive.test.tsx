import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { I18nProvider } from '../i18n';
import type { ArchivedInvoice } from '../api';
import { ArchiveList } from './AdminInvoiceArchive';

const row = (over: Partial<ArchivedInvoice>): ArchivedInvoice => ({ id: 'cs_1', number: 'SPN-00001', kind: 'invoice', date: '2026-11-20', buyer: 'Anna Test', reverses: null, reversed_by: [], anaf: 'ok', message: null, what: 'Spine Premium', total_minor: 3120, currency: 'EUR', pdf: true, signed: false, ...over });
const draw = (invoices: ArchivedInvoice[], filter = { search: '', month: '', anaf: '' }) => renderToStaticMarkup(
  <I18nProvider><ArchiveList view={{ invoices, months: ['2026-11'], total: invoices.length, page: 1, limit: 25 }} filter={filter} onFilter={() => undefined} onPage={() => undefined} /></I18nProvider>);

describe('the list of all invoices', () => {
  it('opens each one’s PDF, and says what a credit note is for and what ANAF refused', () => {
    const html = draw([row({ id: 'storno:cs_1', number: 'SPN-00003', kind: 'credit', reverses: 'SPN-00001', total_minor: 900, anaf: 'nok', message: 'cumpărător lipsă' }), row({ reversed_by: ['SPN-00003'] })]);
    expect(html).toContain('href="/api/admin/invoices/archive/storno%3Acs_1/pdf"');
    for (const said of ['Credit note for', 'Refused by ANAF', 'cumpărător lipsă', 'Accepted by ANAF', 'Anna Test', '€9.00']) expect(html).toContain(said);
  });
  it('offers ANAF’s signed ZIP under the PDF only where ANAF gave one', () => {
    const html = draw([row({ signed: true }), row({ id: 'cs_2', number: 'SPN-00002' })]);
    // Once in the table and once in the phone's list, and never for the one with nothing signed.
    expect(html.match(/anaf\.zip"/g)).toHaveLength(2);
    expect(html).not.toContain('cs_2/anaf.zip');
    expect(html).toContain('href="/api/admin/invoices/archive/cs_1/anaf.zip"');
    expect(html).toContain('Download ANAF’s signed copy of SPN-00001');
  });
  it('has no link where no copy was kept, no ANAF column where a service sends the invoices, and a way back from a search that finds nothing', () => {
    const service = draw([row({ pdf: false, anaf: null, buyer: null, total_minor: null, currency: null })]);
    expect(service).not.toContain('/pdf"');
    expect(service).not.toContain('>ANAF<');
    expect(draw([])).toContain('No invoice has been made yet.');
    expect(draw([], { search: 'x', month: '', anaf: '' })).toContain('Show all');
  });
});
