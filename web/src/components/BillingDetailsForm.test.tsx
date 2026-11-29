import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import BillingDetailsForm, { DetailsFields, checkDetails, guessCountry } from './BillingDetailsForm';
import type { BillingDetails } from 'spine-core/billing/billing-details';

/** The billing details form: Romania asks for a county, Bucharest for a sector, and nowhere else is either asked. */
const base: BillingDetails = { name: 'Ana Test', country: 'FR', city: 'Lyon', address: '1 Rue de Test' };
const draw = (initial: BillingDetails | null) => renderToStaticMarkup(<BillingDetailsForm initial={initial} onSaved={() => undefined} onCancel={() => undefined} />);

describe('the billing details form', () => {
  it('asks a buyer abroad for a name, a country, a city and a street, and no county', () => {
    const html = draw(base);
    for (const id of ['bd-name', 'bd-country', 'bd-city', 'bd-address', 'bd-postal']) expect(html, id).toContain(`id="${id}"`);
    expect(html).not.toContain('id="bd-county"');
    expect(html).not.toContain('id="bd-sector"');
  });

  it('asks a buyer in Romania for a county, listing the counties and Bucharest, and the one chosen is selected', () => {
    const html = draw({ ...base, country: 'RO', county: 'CJ', city: 'Cluj-Napoca' });
    expect(html).toContain('id="bd-county"');
    for (const county of ['Alba', 'Cluj', 'Iași', 'București', 'Vrancea']) expect(html, county).toContain(`>${county}</option>`);
    expect(html).toMatch(/<option value="CJ" selected="">Cluj<\/option>/);
    expect(html).not.toContain('id="bd-sector"');
  });

  it('asks for a sector as well for an address in Bucharest', () => {
    const html = draw({ ...base, country: 'RO', county: 'B', sector: '3', city: 'București' });
    expect(html).toContain('id="bd-sector"');
    expect(html).toMatch(/<option value="3" selected="">3<\/option>/);
  });

  it('says who keeps the name and address: the payment provider, and Spine in the copy of each invoice', () => {
    const html = draw(null);
    expect(html).toContain('The payment provider keeps them as your customer record, and Spine keeps a copy of each invoice');
    expect(html).not.toContain('not by Spine');
  });

  it('offers every country, by name, and keeps the account’s own details to fill in again', () => {
    const html = draw({ ...base, taxId: 'FR123456789', postalCode: '69001' });
    expect(html).toContain('>France</option>');
    expect(html).toContain('>Romania</option>');
    expect(html).toContain('value="Ana Test"');
    expect(html).toContain('value="FR123456789"');
  });

  it('keeps a company’s tax number behind a line of its own, open when one is held', () => {
    const closed = draw(base);
    expect(closed).toContain('Buying for a company?');
    expect(closed).toContain('Add a tax number');
    expect(closed).not.toContain('id="bd-tax"');
    const held = draw({ ...base, taxId: 'FR123456789' });
    expect(held).toContain('id="bd-tax"');
    expect(held).not.toContain('Buying for a company?');
  });

  it('starts from the name it is given where none is held, and never over the account’s own', () => {
    const fresh = renderToStaticMarkup(<BillingDetailsForm initial={null} suggestedName="Maria Exemplu" onSaved={() => undefined} onCancel={() => undefined} />);
    expect(fresh).toContain('value="Maria Exemplu"');
    const held = renderToStaticMarkup(<BillingDetailsForm initial={base} suggestedName="Maria Exemplu" onSaved={() => undefined} onCancel={() => undefined} />);
    expect(held).toContain('value="Ana Test"');
    expect(held).not.toContain('Maria Exemplu');
  });
});

describe('what is wrong with the billing details', () => {
  it('is said for each field that is empty, and for no field that is filled', () => {
    const empty = checkDetails({ country: 'RO' });
    expect(empty).toEqual({ problems: {
      name: 'Write the name the invoice is made out to.',
      county: 'Choose a county; an address in Romania needs one.',
      city: 'Write the city.',
      address: 'Write the street and number.',
    } });
    // The country was chosen: no sentence names it (the one line this replaced said "name, country, city and street" whatever was missing).
    expect(JSON.stringify(empty)).not.toMatch(/country\b/i);
    expect(checkDetails({})).toMatchObject({ problems: { country: 'Choose a country.' } });
    expect(checkDetails({ name: 'Ana Test', country: 'RO', county: 'B', city: 'București', address: 'Str. Exemplu 1' })).toEqual({ problems: { sector: 'Choose the sector (1 to 6); an address in Bucharest needs one.' } });
    expect(checkDetails({ name: 'A'.repeat(201), country: 'FR', city: 'Lyon', address: '1 Rue de Test' })).toEqual({ problems: { name: 'This is too long.' } });
  });

  it('is nothing for details that are whole, and a county chosen for Romania is not sent from another country', () => {
    expect(checkDetails({ name: ' Ana Test ', country: 'FR', county: 'CJ', sector: '2', city: 'Lyon', address: '1 Rue de Test', postalCode: '', taxId: '' }))
      .toEqual({ details: { name: 'Ana Test', country: 'FR', city: 'Lyon', address: '1 Rue de Test' } });
  });

  it('stands under its own field, where a screen reader reads it with the field, and under no other', () => {
    const html = renderToStaticMarkup(<DetailsFields v={{ country: 'RO', name: 'Ana Test' }} problems={{ county: 'Choose a county; an address in Romania needs one.', city: 'Write the city.' }} company={false} onCompany={() => undefined} change={() => undefined} />);
    expect(html).toMatch(/<select id="bd-county"[^>]*aria-invalid="true"[^>]*aria-describedby="bd-county-error"/);
    expect(html).toMatch(/<\/select><p id="bd-county-error" role="alert"[^>]*>Choose a county; an address in Romania needs one\.<\/p>/);
    expect(html).toMatch(/<input id="bd-city"[^>]*aria-invalid="true"[^>]*aria-describedby="bd-city-error"[^>]*\/><p id="bd-city-error" role="alert"/);
    expect(html).not.toMatch(/id="bd-name"[^>]*aria-invalid/);
    expect(html.match(/role="alert"/g)).toHaveLength(2);
  });
});

describe('the first guess at the country', () => {
  it('is the browser’s region, whatever language the screens are in', () => {
    expect(guessCountry('ro', 'it-IT')).toBe('IT');
    expect(guessCountry('ro', 'ro-RO')).toBe('RO');
    expect(guessCountry('en', 'en-GB')).toBe('GB');
    expect(guessCountry('fr', 'fr-BE')).toBe('BE');
    expect(guessCountry('de', 'zh-Hant-TW')).toBe('TW');
  });

  it('is the country of the screens’ language where the browser names no region and is in that language', () => {
    expect(guessCountry('ro', 'ro')).toBe('RO');
    expect(guessCountry('de', 'de')).toBe('DE');
    expect(guessCountry('fr', '')).toBe('FR');
    expect(guessCountry('en', 'en')).toBe('');
  });

  it('is left to the person where the two say different things', () => {
    expect(guessCountry('ro', 'en-US')).toBe(''); // English is how software comes: it says nothing of where someone lives
    expect(guessCountry('ro', 'en')).toBe('');
    expect(guessCountry('fr', 'de')).toBe('');
    expect(guessCountry('en', 'en-XX')).toBe('');
  });
});
