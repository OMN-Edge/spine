import { exemptMention } from './plugins/tax/anaf/vat.js';
import type { ZeroVat } from './plugins/tax/anaf/ubl.js';

/**
 * Billing's settings, read from the environment of the process it runs in (docs/billing.md, docs/efactura.md). The names are the ones the live service has used since before billing
 * was a service (`SPINE_BILLING`, `STRIPE_SECRET_KEY`, `SPINE_INVOICING_PROVIDER` ...), so a deployment keeps its settings; step 2 of docs/billing-service.md keeps a company's in its
 * database instead. Off unless `SPINE_BILLING=on`; on, it needs every setting of the payment provider and of the invoicing, or the process does not start (P3).
 */
export interface PaymentSettings {
  /** Who takes the payments (`SPINE_PAYMENT_PROVIDER`): one at a time. */
  provider: 'stripe';
  environment: 'sandbox' | 'production';
  apiKey: string;
  webhookSecret: string;
}

/** The settings of the company's own numbering and, where `efactura` is on, of its link to ANAF. */
export interface OwnInvoicingSettings {
  /** ANAF's test platform or the real one. */
  mode: 'test' | 'prod';
  clientId: string;
  clientSecret: string;
  /** Where ANAF sends the browser back to once the operator has signed in with the certificate. */
  redirectUri: string;
  /** The 32 bytes that seal ANAF's tokens in the store (with e-Factura off, the key the app gives for links: nothing is sealed). */
  key: Buffer;
  series: string;
  zeroVat: ZeroVat;
  /** The address the service is reached at. */
  publicUrl: string;
}

interface Common {
  enabled: true;
  vatPercent: number;
  /** Each invoice is sent to e-Factura. */
  efactura: boolean;
  /** The wording of the art. 310 mention where it is not the law's own: set, `''` for none; unset, the law's. */
  exemptNote?: string;
  exemptNoteEn?: string;
}

/** Who numbers the invoices: the company's own series (`spine`, the value the setting has always had) or Billyou. */
export type InvoicingSettings =
  | { enabled: false; /** What is wrong with its settings, where that is why it is off. */ problems?: string[] }
  | (Common & { issuer: 'spine'; direct: OwnInvoicingSettings })
  | (Common & { issuer: 'billyou'; billyou: { apiKey: string; seriesId: string; zeroVat: { taxCategory: 'O' | 'Z' | 'E' | 'AE' } | null } });

/** On, the payments' settings and the invoicing's: invoicing whose settings cannot be read is off (with its problems), so payments and plans go on and the operator is told why. */
export type BillingSettings = { enabled: false } | { enabled: true; payment: PaymentSettings; invoicing: InvoicingSettings };

/** What the app running billing gives the settings: whether its instance sells at all, and a key for links where there is no e-Factura key. */
export interface SettingsOptions { instance: 'public' | 'private'; linksKey: () => Buffer }

/**
 * The settings, with every problem added to `problems` (none when billing is off): at start-up every one of them stops the process. Read later, what is wrong with the invoicing's
 * may go to `invoicingProblems` instead, and the invoicing is then off rather than everything.
 */
export function readSettings(env: NodeJS.ProcessEnv, options: SettingsOptions, problems: string[], invoicingProblems: string[] = problems): BillingSettings {
  const payment = readPayment(env, options.instance, problems);
  const found: string[] = [];
  const invoicing = readInvoicing(env, payment, options, found);
  invoicingProblems.push(...found);
  if (!payment) return { enabled: false };
  return { enabled: true, payment, invoicing: found.length > 0 ? { enabled: false, problems: found } : invoicing };
}

/** Whether billing is on, and nothing else (`SPINE_BILLING`). */
export const billingIsOn = (env: NodeJS.ProcessEnv): boolean => (env.SPINE_BILLING ?? 'off').toLowerCase() === 'on';

function readPayment(env: NodeJS.ProcessEnv, instance: 'public' | 'private', problems: string[]): PaymentSettings | null {
  const raw = (env.SPINE_BILLING ?? 'off').toLowerCase();
  if (raw !== 'on' && raw !== 'off') problems.push(`SPINE_BILLING is "${raw}"; expected on or off`);
  if (raw !== 'on') return null;
  // A private deployment is for the people its administrator lets in; nobody pays to be in it.
  if (instance === 'private') problems.push('SPINE_BILLING=on does not go with SPINE_INSTANCE=private: a private deployment has no plans to buy');
  // It was called SPINE_BILLING_PROVIDER, which read as if it were the invoicing's: a process that still has the old name says so.
  if ((env.SPINE_BILLING_PROVIDER ?? '').trim() !== '') problems.push('SPINE_BILLING_PROVIDER is now SPINE_PAYMENT_PROVIDER (stripe)');
  const provider = (env.SPINE_PAYMENT_PROVIDER ?? 'stripe').trim().toLowerCase();
  if (provider !== 'stripe') problems.push(`SPINE_PAYMENT_PROVIDER is "${provider}"; the only provider is stripe`);
  const need = (name: string): string => {
    const value = (env[name] ?? '').trim();
    if (!value) problems.push(`SPINE_BILLING=on needs ${name}`);
    return value;
  };
  const apiKey = need('STRIPE_SECRET_KEY');
  // The key says its own mode: `sk_test_`/`rk_test_` is the sandbox, `sk_live_`/`rk_live_` charges.
  const environment = /^(sk|rk)_test_/.test(apiKey) ? 'sandbox' : /^(sk|rk)_live_/.test(apiKey) ? 'production' : '';
  if (apiKey && !environment) problems.push('STRIPE_SECRET_KEY must be a Stripe secret or restricted key (sk_test_, rk_test_, sk_live_ or rk_live_)');
  return { provider: 'stripe', environment: environment === 'production' ? 'production' : 'sandbox', apiKey, webhookSecret: need('STRIPE_WEBHOOK_SECRET') };
}

/**
 * How the invoices are made, when billing is on: billing always issues the invoice (the document, its PDF, the copy kept); what is chosen is who numbers it and sends it to ANAF:
 * `SPINE_INVOICING_PROVIDER`, `spine` (the company's own series and, with `SPINE_EFACTURA=on`, its own link to ANAF) or `billyou`. A process that takes live payments and sends
 * nothing to e-Factura does not start: the VAT is the accountant's word and is never assumed (docs/billing.md, "Invoices").
 */
function readInvoicing(env: NodeJS.ProcessEnv, payment: PaymentSettings | null, options: SettingsOptions, problems: string[]): InvoicingSettings {
  const renamed: [string, string][] = [
    ['SPINE_INVOICING', 'SPINE_INVOICING_PROVIDER (spine or billyou)'],
    ['SPINE_INVOICING_EFACTURA', 'SPINE_EFACTURA (on or off)'],
    ['SPINE_EFACTURA_SERIES', 'SPINE_INVOICING_SERIES'],
  ];
  for (const [old, now] of renamed) if ((env[old] ?? '').trim() !== '') problems.push(`${old} is now ${now}`);
  const named = (env.SPINE_INVOICING_PROVIDER ?? '').trim().toLowerCase();
  if (!payment) {
    if (named) problems.push('SPINE_INVOICING_PROVIDER needs SPINE_BILLING=on: the operator issues an invoice for each payment');
    return { enabled: false };
  }
  const issuer = named || 'spine';
  if (issuer !== 'spine' && issuer !== 'billyou') {
    problems.push(`SPINE_INVOICING_PROVIDER is "${issuer}"; expected spine or billyou (every payment is invoiced: none and efactura are no longer values)`);
    return { enabled: false };
  }
  const need = (name: string): string => {
    const value = (env[name] ?? '').trim();
    if (!value) problems.push(`SPINE_INVOICING_PROVIDER=${issuer} needs ${name}`);
    return value;
  };
  const raw = (env.SPINE_EFACTURA ?? '').trim().toLowerCase();
  if (raw !== '' && raw !== 'on' && raw !== 'off') problems.push(`SPINE_EFACTURA is "${raw}"; expected on or off`);
  const efactura = raw === 'on';
  // Live payments with nothing sent to e-Factura are not a state to run in. (A test key may run without: it is the way to try the rest.)
  if (payment.environment === 'production' && !efactura) problems.push('SPINE_BILLING with a live Stripe key needs SPINE_EFACTURA=on: the operator sends each invoice to e-Factura');
  const rawNote = (env.SPINE_INVOICING_VAT_NOTE ?? '').trim();
  const exemptNote = rawNote.toLowerCase() === 'off' ? '' : rawNote ? rawNote.slice(0, 200) : undefined;
  const rawNoteEn = (env.SPINE_INVOICING_VAT_NOTE_EN ?? '').trim().slice(0, 200);
  const wording = { ...(exemptNote === undefined ? {} : { exemptNote }), ...(rawNoteEn ? { exemptNoteEn: rawNoteEn } : {}) };
  if (issuer === 'spine') {
    const direct = readOwn(env, efactura, exemptMention(wording), need, options, problems);
    return { enabled: true, issuer, vatPercent: 0, efactura, direct, ...wording };
  }
  if ((env.SPINE_INVOICING_SERIES ?? '').trim()) problems.push('SPINE_INVOICING_SERIES is the company\'s own series; with SPINE_INVOICING_PROVIDER=billyou the service numbers the invoices (BILLYOU_SERIES_ID)');
  const billyou = { apiKey: need('BILLYOU_API_KEY'), seriesId: need('BILLYOU_SERIES_ID'), zeroVat: { taxCategory: 'O' as const } };
  return { enabled: true, issuer, vatPercent: 0, efactura, billyou, ...wording };
}

/** The settings of the company's own numbering, and where `efactura` is on, of its link to ANAF. With e-Factura off nothing is sent and no ANAF setting is asked for. */
function readOwn(env: NodeJS.ProcessEnv, efactura: boolean, zeroVat: ZeroVat, need: (name: string) => string, options: SettingsOptions, problems: string[]): OwnInvoicingSettings {
  const series = (env.SPINE_INVOICING_SERIES ?? 'SPN').trim().toUpperCase();
  const publicUrl = `https://${need('SPINE_DOMAIN')}`;
  if (!efactura) return { mode: 'test', clientId: '', clientSecret: '', redirectUri: `${publicUrl}/api/admin/efactura/callback`, key: options.linksKey(), series, zeroVat, publicUrl };
  const mode = (env.SPINE_EFACTURA_MODE ?? 'test').trim().toLowerCase();
  if (mode !== 'test' && mode !== 'prod') problems.push(`SPINE_EFACTURA_MODE is "${mode}"; expected test or prod`);
  const rawKey = need('SPINE_EFACTURA_KEY');
  const key = Buffer.from(rawKey, 'base64');
  if (rawKey && key.length !== 32) problems.push('SPINE_EFACTURA_KEY must be 32 random bytes in base64 (openssl rand -base64 32)');
  const redirectUri = need('SPINE_EFACTURA_REDIRECT_URI');
  if (redirectUri && !redirectUri.startsWith('https://')) problems.push('SPINE_EFACTURA_REDIRECT_URI must be an https address: ANAF refuses any other');
  return { mode: mode === 'prod' ? 'prod' : 'test', clientId: need('ANAF_CLIENT_ID'), clientSecret: need('ANAF_CLIENT_SECRET'), redirectUri, key, series, zeroVat, publicUrl };
}

/** The settings whose values are secrets of billing's: a process that is not billing (the relay) refuses to start with any of them in its environment. */
export const SECRET_SETTINGS = ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', 'BILLYOU_API_KEY', 'ANAF_CLIENT_SECRET', 'SPINE_EFACTURA_KEY'] as const;
