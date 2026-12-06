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

/** What the plugins are given of billing's own: who the seller is and what VAT an invoice carries, read each time one is made, and what an invoice's header shows. */
export interface PluginNeeds { seller: () => Promise<UblSeller | null>; vat: (country: string, onDate: string) => Promise<VatTreatment>; brand: DocumentBrand }

/** Made once for a store and the same settings: a plugin keeps a token between calls. */
const made = new WeakMap<object, { key: string; plugins: InvoicingPlugins }>();

export function invoicingPlugins(store: Pick<BillingStore, 'billing'>, settings: Active, needs: PluginNeeds): InvoicingPlugins {
  const key = JSON.stringify([settings.issuer, settings.issuer === 'billyou' ? settings.billyou : { ...settings.direct, key: settings.direct.key.toString('base64') }, settings.vatPercent]);
  const had = made.get(store.billing);
  if (had?.key === key) return had.plugins;
  let plugins: InvoicingPlugins;
  if (settings.issuer === 'spine') {
    const own = openEfactura({ ...settings.direct, seller: needs.seller, vat: needs.vat }, store.billing, { brand: needs.brand });
    plugins = { issuer: own.issuer, own };
  } else {
    const issuer = billyouIssuer({ apiKey: settings.billyou.apiKey, seriesId: settings.billyou.seriesId, exchangeRate: (currency, date) => bnrRate(currency, fetch, Date.now(), date), ...(settings.billyou.zeroVat ? { zeroVat: settings.billyou.zeroVat } : {}) });
    plugins = { issuer, own: null };
  }
  made.set(store.billing, { key, plugins });
  return plugins;
}

export type { InvoiceIssuer, InvoiceDraft, IssuedInvoice } from './issuer.js';
export { InvoiceError } from './issuer.js';
