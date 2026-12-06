import type { AnafStore } from '../tax/anaf/index.js';
import { AnafError, makeEfactura, type Efactura as AnafEfactura, type EfacturaIssuer, type AnafConfig } from '../tax/anaf/index.js';
import type { DocumentBrand } from '../tax/anaf/index.js';
import { bnrRate } from '../../domain/bnr.js';
import { InvoiceError, type InvoiceIssuer } from './issuer.js';

/**
 * The company's own numbering as an invoicing plugin: the ANAF code (`plugins/tax/anaf/`) does the work and throws its own error; this turns it into the one the queue decides by
 * (`InvoiceError`, with the same `retry` and status), and gives it the National Bank's rate. A document's PDF is made here and given as a file (`api/app.ts`); the address in its
 * links is billing's own (`PDF_PATH`), where the service of step 2 serves it.
 */
const PDF_PATH = '/v1/invoices';

/** The issuer the queue calls, with the PDF the route serves. */
export type EfacturaForBilling = Omit<AnafEfactura, 'issuer'> & { issuer: InvoiceIssuer & Pick<EfacturaIssuer, 'pdf' | 'pdfByAnaf'> };

/** Every call of `issuer` answers as `InvoiceIssuer` says: an error of the ANAF folder is the same error in the billing code's class. */
function asInvoiceIssuer(issuer: EfacturaIssuer): EfacturaForBilling['issuer'] {
  const wrapped = <A extends unknown[], R>(call: (...args: A) => Promise<R>) => async (...args: A): Promise<R> => {
    try { return await call(...args); } catch (err) { throw err instanceof AnafError ? new InvoiceError(err.message, err.retry, err.status) : err; }
  };
  return {
    id: issuer.id,
    repeatSafe: issuer.repeatSafe,
    keepsDocuments: true,
    decidesVat: true,
    reversesFromCopy: true,
    ...(issuer.reversesPart ? { reversesPart: true } : {}),
    issue: wrapped(issuer.issue.bind(issuer)),
    pdfUrl: wrapped(issuer.pdfUrl.bind(issuer)),
    reverse: wrapped(issuer.reverse.bind(issuer)),
    sendToAnaf: wrapped(issuer.sendToAnaf.bind(issuer)),
    pdf: wrapped(issuer.pdf.bind(issuer)),
    pdfByAnaf: wrapped(issuer.pdfByAnaf.bind(issuer)),
  };
}

export function openEfactura(config: AnafConfig, store: AnafStore, extra: { fetcher?: typeof fetch; now?: () => Date; brand?: DocumentBrand } = {}): EfacturaForBilling {
  const made = makeEfactura(config, store, { pdfPath: PDF_PATH, exchangeRate: (currency, date) => bnrRate(currency, fetch, Date.now(), date), ...extra });
  return { ...made, issuer: asInvoiceIssuer(made.issuer) };
}
