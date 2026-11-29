import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { BUCHAREST, COUNTRIES, RO_COUNTIES, billingDetailsSchema, type BillingDetails } from 'spine-core/billing/billing-details';
import { api } from '../api';
import { msg, useI18n } from '../i18n';
import { buttonClass, fieldClass, Notice } from './AuthCard';

/**
 * Who an invoice is made out to, asked before a purchase where the operator issues the invoices (docs/billing.md). A buyer in Romania also gives a county (and a
 * sector in Bucharest), which e-Factura cannot do without and the payment provider's page does not ask for. The details are kept with the payment provider as the
 * customer's record and read back here to fill the form again; each invoice made from them is kept by Spine too (`own-pdf.ts`), which the form says.
 *
 * What is wrong is said at its field, under it, and goes when the field is put right. A company's tax number is behind a line of its own: most buyers are a person.
 */
type Field = keyof BillingDetails;
type Draft = Partial<Record<Field, string>>;
export type Problems = Partial<Record<Field, string>>;

/**
 * A first guess at the country, for the person to change. The browser's region where it names one ("it-IT" is Italy, whatever language the screens are in); with none, the
 * country of the screens' language where it has one and the browser is in that language. Where the two say different things nothing is chosen: a browser in English is how
 * software comes and says nothing of where someone lives, so beside screens in another language it is no answer.
 */
export function guessCountry(lang: string, browser: string = typeof navigator === 'undefined' ? '' : navigator.language ?? ''): string {
  const byLanguage = lang === 'ro' ? 'RO' : lang === 'fr' ? 'FR' : lang === 'de' ? 'DE' : '';
  if (!browser) return byLanguage;
  const [base = '', ...rest] = browser.split('-');
  const region = rest.find(part => /^[A-Za-z]{2}$/.test(part))?.toUpperCase() ?? '';
  if (!region) return base.toLowerCase() === lang ? byLanguage : '';
  if (base.toLowerCase() === 'en' && lang !== 'en') return '';
  return COUNTRIES.includes(region) ? region : '';
}

const WORDS: Record<Field, string> = {
  name: msg('Write the name the invoice is made out to.'),
  country: msg('Choose a country.'),
  county: msg('Choose a county; an address in Romania needs one.'),
  sector: msg('Choose the sector (1 to 6); an address in Bucharest needs one.'),
  city: msg('Write the city.'),
  address: msg('Write the street and number.'),
  postalCode: msg('This is too long.'),
  taxId: msg('This is too long.'),
};

/** What is asked of a draft and what is wrong with it, a sentence for each field that is. What is only asked in Romania is not sent from anywhere else, and a field left empty is not sent at all. */
export function checkDetails(v: Draft): { details: BillingDetails } | { problems: Problems } {
  const romania = v.country === 'RO';
  const candidate = Object.fromEntries(Object.entries({ ...v, county: romania ? v.county : undefined, sector: romania && v.county === BUCHAREST ? v.sector : undefined })
    .filter(([, value]) => typeof value === 'string' && value.trim() !== ''));
  const parsed = billingDetailsSchema.safeParse(candidate);
  if (parsed.success) return { details: parsed.data };
  // The schema looks at the county only once the plain fields are whole, and a person is told of everything at once: it is asked again with those fields stood in for.
  const whole = billingDetailsSchema.safeParse({ ...candidate, name: 'x', city: 'x', address: 'x' });
  const problems: Problems = {};
  for (const issue of [...parsed.error.issues, ...(whole.success ? [] : whole.error.issues)]) {
    const field = issue.path[0] as Field | undefined;
    if (field && field in WORDS && !problems[field]) problems[field] = issue.code === 'too_big' ? msg('This is too long.') : WORDS[field];
  }
  return { problems };
}

const labelClass = 'block text-sm text-gray-700 mb-1';

/** The fields, from a draft and what is wrong with it. */
export function DetailsFields({ v, problems, company, onCompany, change }: {
  v: Draft;
  problems: Problems;
  /** Whether the tax number's field is open. */
  company: boolean;
  onCompany: () => void;
  change: (next: Draft) => void;
}) {
  const { t, lang } = useI18n();
  const countries = useMemo(() => {
    let names: Intl.DisplayNames;
    try { names = new Intl.DisplayNames([lang], { type: 'region' }); } catch { names = new Intl.DisplayNames(['en'], { type: 'region' }); }
    return COUNTRIES.map(code => ({ code, name: names.of(code) ?? code })).sort((a, b) => a.name.localeCompare(b.name, lang));
  }, [lang]);
  const set = (key: Field) => (e: { target: { value: string } }) => change({ [key]: e.target.value });
  const romania = v.country === 'RO';
  // What a field with something wrong carries, and the sentence under it, which a screen reader reads with the field.
  const wrong = (key: Field) => (problems[key] ? { 'aria-invalid': true, 'aria-describedby': `bd-${key}-error` } as const : {});
  const said = (key: Field) => problems[key] && <p id={`bd-${key}-error`} role="alert" className="mt-1 text-sm text-red-600">{t(problems[key]!)}</p>;
  return (
    <>
      <div className="mb-3">
        <label className={labelClass} htmlFor="bd-name">{t('Name (a person or a company)')}</label>
        <input id="bd-name" autoComplete="name" value={v.name ?? ''} onChange={set('name')} className={fieldClass} {...wrong('name')} />
        {said('name')}
      </div>
      <div className="mb-3">
        <label className={labelClass} htmlFor="bd-country">{t('Country')}</label>
        <select id="bd-country" autoComplete="country" value={v.country ?? ''} onChange={e => change({ country: e.target.value, county: undefined, sector: undefined })} className={fieldClass} {...wrong('country')}>
          <option value="" disabled>{t('Choose a country')}</option>
          {countries.map(c => <option key={c.code} value={c.code}>{c.name}</option>)}
        </select>
        {said('country')}
      </div>
      {romania && (
        <div className="mb-3">
          <label className={labelClass} htmlFor="bd-county">{t('County')}</label>
          <select id="bd-county" value={v.county ?? ''} onChange={e => change({ county: e.target.value, sector: undefined })} className={fieldClass} {...wrong('county')}>
            <option value="" disabled>{t('Choose a county')}</option>
            {RO_COUNTIES.map(c => <option key={c.code} value={c.code}>{c.name}</option>)}
          </select>
          {said('county')}
        </div>
      )}
      {romania && v.county === BUCHAREST && (
        <div className="mb-3">
          <label className={labelClass} htmlFor="bd-sector">{t('Sector')}</label>
          <select id="bd-sector" value={v.sector ?? ''} onChange={set('sector')} className={fieldClass} {...wrong('sector')}>
            <option value="" disabled>{t('Choose a sector')}</option>
            {[1, 2, 3, 4, 5, 6].map(n => <option key={n} value={String(n)}>{n}</option>)}
          </select>
          {said('sector')}
        </div>
      )}
      <div className="mb-3">
        <label className={labelClass} htmlFor="bd-city">{t('City')}</label>
        <input id="bd-city" autoComplete="address-level2" value={v.city ?? ''} onChange={set('city')} className={fieldClass} {...wrong('city')} />
        {said('city')}
      </div>
      <div className="mb-3">
        <label className={labelClass} htmlFor="bd-address">{t('Street and number')}</label>
        <input id="bd-address" autoComplete="address-line1" value={v.address ?? ''} onChange={set('address')} className={fieldClass} {...wrong('address')} />
        {said('address')}
      </div>
      <div className="mb-3">
        <label className={labelClass} htmlFor="bd-postal">{t('Postal code (optional)')}</label>
        <input id="bd-postal" autoComplete="postal-code" value={v.postalCode ?? ''} onChange={set('postalCode')} className={fieldClass} {...wrong('postalCode')} />
        {said('postalCode')}
      </div>
      {company ? (
        <div className="mb-3">
          <label className={labelClass} htmlFor="bd-tax">{t('Company tax number (a CUI or a VAT number)')}</label>
          <input id="bd-tax" value={v.taxId ?? ''} onChange={set('taxId')} className={fieldClass} {...wrong('taxId')} />
          {said('taxId')}
        </div>
      ) : (
        <p className="mb-3 text-sm text-gray-700">{t('Buying for a company?')} <button type="button" onClick={onCompany} className="text-brand-600 hover:underline">{t('Add a tax number')}</button></p>
      )}
    </>
  );
}

export default function BillingDetailsForm({ initial, suggestedName = '', onSaved, onCancel }: {
  initial: BillingDetails | null;
  /** The name to start from where none is held: the account's own person's, for the buyer to change. */
  suggestedName?: string;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const { t, lang } = useI18n();
  const [v, setV] = useState<Draft>(initial ?? { country: guessCountry(lang), name: suggestedName });
  const [problems, setProblems] = useState<Problems>({});
  const [company, setCompany] = useState(!!initial?.taxId);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // The people are read after the page is drawn: the name is put in when it comes, unless one has been typed.
  useEffect(() => { if (!initial && suggestedName) setV(d => (d.name ? d : { ...d, name: suggestedName })); }, [initial, suggestedName]);

  const change = (next: Draft) => {
    setV(d => ({ ...d, ...next }));
    // A sentence goes when its field is changed, not at the next save (and a county's with the country it was asked for).
    setProblems(p => Object.fromEntries(Object.entries(p).filter(([key]) => !(key in next))));
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    const checked = checkDetails(company ? v : { ...v, taxId: undefined });
    if ('problems' in checked) { setProblems(checked.problems); return; }
    setProblems({});
    setBusy(true);
    try {
      await api.billing.saveDetails(checked.details);
      onSaved();
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : t('Could not save the billing details'));
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} noValidate>
      <h2 className="font-medium text-gray-900 mb-1">{t('Billing details')}</h2>
      <p className="text-sm text-gray-500 mb-3">{t('Your invoice is made out to this name and address. The payment provider keeps them as your customer record, and Spine keeps a copy of each invoice for as long as the law requires.')}</p>
      <DetailsFields v={v} problems={problems} company={company} onCompany={() => setCompany(true)} change={change} />
      {error && <Notice kind="error">{error}</Notice>}
      <button type="submit" disabled={busy} className={buttonClass}>{busy ? t('Saving…') : t('Save and continue')}</button>
      <button type="button" disabled={busy} onClick={onCancel} className="mt-2 text-sm text-brand-600 hover:underline">{t('Cancel')}</button>
    </form>
  );
}
