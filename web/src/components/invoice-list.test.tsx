import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import InvoiceList, { type InvoiceRow } from './InvoiceList';

/**
 * The list of an account's invoices: a row is the paper in one line (its number, its day, what it is for, its total), so that nobody has to open a PDF to learn what a payment
 * was. A row whose document was not kept is its number and day alone.
 */
Object.assign(globalThis, {
  document: { documentElement: { getAttribute: () => null } },
  window: { matchMedia: () => ({ matches: false }), location: { search: '', origin: 'https://spine.example' } },
});

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const draw = (invoices: InvoiceRow[]) => text(renderToStaticMarkup(<InvoiceList invoices={invoices} />));

describe('the list of invoices', () => {
  it('says of each what it is for and its total, a credit note’s by its name and below nought', () => {
    const page = draw([
      { ref: 'in_2', number: 'TST-00004', at: '2026-11-28T10:00:00.000Z', credit_note: false, what: 'Spine Family', total_minor: 5780, currency: 'EUR' },
      { ref: 'storno:cs_1:re_1', number: 'TST-00002', at: '2026-11-27T10:00:00.000Z', credit_note: true, what: 'Spine Premium', total_minor: -3120, currency: 'EUR' },
    ]);
    expect(page).toMatch(/TST-00004 28 Nov(ember)? 2026 Spine Family €57\.80 Download/);
    expect(page).toMatch(/TST-00002 27 Nov(ember)? 2026 Credit note, Spine Premium -€31\.20 Download/);
    // Columns, not a string of facts joined by dots.
    expect(page).not.toContain('·');
  });

  it('shows the number and the day alone where no document was kept', () => {
    const page = draw([{ ref: 'cs_old', number: 'SPN-00001', at: '2026-10-02T10:00:00.000Z', credit_note: false, what: null, total_minor: null, currency: null }, { ref: 'cs_older', number: 'SPN-00000', at: '2026-10-01T10:00:00.000Z', credit_note: false }]);
    expect(page).toMatch(/SPN-00001 2 Oct(ober)? 2026 Download/);
    expect(page).not.toContain('€');
    expect(page).not.toContain('null');
  });
});
