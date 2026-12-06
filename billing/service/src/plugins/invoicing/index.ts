import type { BillingStore } from '../../store/port.js';
import type { InvoicingSettings } from '../../settings.js';
import type { DocumentBrand, UblSeller, VatTreatment } from '../tax/anaf/index.js';
import { bnrRate } from '../../domain/bnr.js';
import { billyouIssuer } from './billyou.js';
import { openEfactura, type EfacturaForBilling } from './own.js';
import type { InvoiceIssuer } from './issuer.js';

/**
 * The invoicing plugins: the one place that knows which there are. The company numbers its invoices with one of them (the settings'): its own series (`own.ts`, with the link to ANAF's
 * e-Factura where it is on) or Billyou (`billyou.ts`). What the rest of billing gets is the plugin behind `InvoiceIssuer` and, where it is the company's own numbering, the link to the
 * tax authority and the documents it keeps.
 */
type Active = Extract<InvoicingSettings, { enabled: true }>;

export interface InvoicingPlugins {
  issuer: InvoiceIssuer;
  /** The company's own numbering with its documents and its link to ANAF; null where a service numbers the invoices. */
  own: EfacturaForBilling | null;
}

/**
 * What the plugins are given of billing's own: who the seller is and what VAT an invoice carries, read each time one is made, and what an invoice's header shows. `fetcher` and `now`
 * are for the tests (a plugin reaches its outside service with the global `fetch` and the clock otherwise).
 */
export interface PluginNeeds { seller: () => Promise<UblSeller | null>; vat: (country: string, onDate: string) => Promise<VatTreatment>; brand: DocumentBrand; fetcher?: typeof fetch; now?: () => Date }

type Id = Active['issuer'];
type Store = Pick<BillingStore, 'billing'>;

/** An invoicing plugin as the registry knows it: what its settings are, as one key (the same key, the same plugin), and how it is made. */
interface Entry<K extends Id> {
  key(settings: Extract<Active, { issuer: K }>): unknown;
  make(settings: Extract<Active, { issuer: K }>, store: Store, needs: PluginNeeds): InvoicingPlugins;
}

/** The invoicing plugins by the id the settings give: the one place a provider of invoicing is named. A new one is an entry here and a file beside this, and passes `contract.ts`. */
export const INVOICING: { [K in Id]: Entry<K> } = {
  spine: {
    key: settings => ({ ...settings.direct, key: settings.direct.key.toString('base64') }),
    make: (settings, store, needs) => {
      const own = openEfactura({ ...settings.direct, seller: needs.seller, vat: needs.vat }, store.billing, { brand: needs.brand, ...(needs.fetcher ? { fetcher: needs.fetcher } : {}), ...(needs.now ? { now: needs.now } : {}) });
      return { issuer: own.issuer, own };
    },
  },
  billyou: {
    key: settings => settings.billyou,
    make: (settings, _store, needs) => ({
      issuer: billyouIssuer({
        apiKey: settings.billyou.apiKey, seriesId: settings.billyou.seriesId, exchangeRate: (currency, date) => bnrRate(currency, fetch, Date.now(), date),
        ...(settings.billyou.zeroVat ? { zeroVat: settings.billyou.zeroVat } : {}), ...(needs.fetcher ? { fetcher: needs.fetcher } : {}),
      }),
      own: null,
    }),
  },
};

/** Made once for a store and the same settings: a plugin keeps a token between calls. */
const made = new WeakMap<object, { key: string; plugins: InvoicingPlugins }>();

export function invoicingPlugins(store: Store, settings: Active, needs: PluginNeeds): InvoicingPlugins {
  // The entry the settings name, with the settings of that entry (the compiler cannot follow the id to the entry's own type).
  const entry = INVOICING[settings.issuer] as Entry<Id>;
  const key = JSON.stringify([settings.issuer, entry.key(settings as never), settings.vatPercent]);
  const had = made.get(store.billing);
  if (had?.key === key) return had.plugins;
  const plugins = entry.make(settings as never, store, needs);
  made.set(store.billing, { key, plugins });
  return plugins;
}

export type { InvoiceIssuer, InvoiceDraft, IssuedInvoice } from './issuer.js';
export { InvoiceError } from './issuer.js';
