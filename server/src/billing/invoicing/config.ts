import { ConfigError } from 'spine-core/config.js';
import { loadBillingConfig, type BillingConfig } from '../config.js';
import { serverKey } from '../../config.js';
import { exemptMention } from 'billing-service/plugins/tax/anaf/index.js';
import type { ZeroVat } from 'billing-service/plugins/tax/anaf/index.js';

/**
 * How the operator's invoices are made, when billing is on (Stripe takes the payment and the operator is the seller). Spine always issues the invoice: the document, its PDF, the copy kept and the mail to the buyer. What is chosen is who numbers it
 * and sends it to ANAF: **`SPINE_INVOICING_PROVIDER`**, `spine` (Spine's own series and, with `SPINE_EFACTURA=on`, its own link to ANAF) or `billyou` (a service numbers it from its series and, with `SPINE_EFACTURA=on`, sends it to ANAF).
 * `SPINE_EFACTURA` says whether each invoice goes to e-Factura, and `SPINE_INVOICING_MAIL` whether Spine tells the buyer. A process that takes live payments and sends nothing to e-Factura does not start (P3):
 * the VAT is the accountant's word and is never assumed (`docs/billing.md`, "Invoices").
 */
export interface EfacturaConfig {
  /** ANAF's test platform or the real one: a test run needs the same sign-in and certificate. */
  mode: 'test' | 'prod';
  clientId: string;
  clientSecret: string;
  /** The address ANAF sends the browser back to once the operator has signed in with the certificate (registered with the application at ANAF). */
  redirectUri: string;
  /** The 32 bytes that seal ANAF's tokens in the store (where e-Factura is off, a key made from the session secret: nothing is sealed, and it signs the links to a PDF). */
  key: Buffer;
  series: string;
  zeroVat: ZeroVat;
  /** The address the server is served from, for the links to an invoice's PDF. */
  publicUrl: string;
}

/** What both providers share: the VAT the operator charges in a line (0: the buyer's own is put on each invoice), whether each invoice is sent to e-Factura, and whether Spine mails the buyer. */
interface Common {
  enabled: true;
  vatPercent: number;
  efactura: boolean;
  mail: boolean;
  /** The wording of the art. 310 mention where it is not the law's own: set, `''` for none; unset, the law's. */
  exemptNote?: string;
  /** The same in English, for the page of a buyer abroad: unset, the law's English beside the law's words, and the Romanian beside the accountant's. */
  exemptNoteEn?: string;
}

export type InvoicingConfig =
  | { enabled: false }
  | (Common & { issuer: 'spine'; direct: EfacturaConfig })
  | (Common & { issuer: 'billyou'; billyou: { apiKey: string; seriesId: string; zeroVat: { taxCategory: 'O' | 'Z' | 'E' | 'AE' } | null } });

export function readInvoicingConfig(env: NodeJS.ProcessEnv, billing: BillingConfig, problems: string[]): InvoicingConfig {
  // The names these settings had before: a process that still has one says so, rather than do something other than what its operator wrote.
  const renamed: [string, string][] = [
    ['SPINE_INVOICING', 'SPINE_INVOICING_PROVIDER (spine or billyou)'],
    ['SPINE_INVOICING_EFACTURA', 'SPINE_EFACTURA (on or off)'],
    ['SPINE_EFACTURA_SERIES', 'SPINE_INVOICING_SERIES'],
  ];
  for (const [old, now] of renamed) if ((env[old] ?? '').trim() !== '') problems.push(`${old} is now ${now}`);
  const named = (env.SPINE_INVOICING_PROVIDER ?? '').trim().toLowerCase();
  if (!billing.enabled) {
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
  const flag = (name: string, fallback: boolean): boolean => {
    const raw = (env[name] ?? '').trim().toLowerCase();
    if (raw === '') return fallback;
    if (raw !== 'on' && raw !== 'off') problems.push(`${name} is "${raw}"; expected on or off`);
    return raw === 'on';
  };
  const efactura = flag('SPINE_EFACTURA', false);
  const mail = flag('SPINE_INVOICING_MAIL', true);
  // Live payments with nothing sent to e-Factura are not a state to run in: the operator is the seller, and an invoice to a company in Romania is one it must send. (A test key may run without: it is the way to try the rest.)
  if (billing.environment === 'production' && !efactura) problems.push('SPINE_BILLING with a live Stripe key needs SPINE_EFACTURA=on: the operator sends each invoice to e-Factura');

  // The VAT of an invoice is the buyer's own: where the buyer is and whether the company is registered for VAT (the settings on the invoices page, `vat.ts`), for a service as for Spine's own link. Only the wording
  // of the art. 310 mention can be set here: unset, the law's own; `off`, none.
  const rawNote = (env.SPINE_INVOICING_VAT_NOTE ?? '').trim();
  const exemptNote = rawNote.toLowerCase() === 'off' ? '' : rawNote ? rawNote.slice(0, 200) : undefined;
  const rawNoteEn = (env.SPINE_INVOICING_VAT_NOTE_EN ?? '').trim().slice(0, 200);
  const wording = { ...(exemptNote === undefined ? {} : { exemptNote }), ...(rawNoteEn ? { exemptNoteEn: rawNoteEn } : {}) };
  if (issuer === 'spine') {
    const direct = readEfacturaConfig(env, efactura, exemptMention(wording), need, problems);
    return { enabled: true, issuer, vatPercent: 0, efactura, mail, direct, ...wording };
  }
  if ((env.SPINE_INVOICING_SERIES ?? '').trim()) problems.push('SPINE_INVOICING_SERIES is Spine\'s own series; with SPINE_INVOICING_PROVIDER=billyou the service numbers the invoices (BILLYOU_SERIES_ID)');
  const billyou = { apiKey: need('BILLYOU_API_KEY'), seriesId: need('BILLYOU_SERIES_ID'), zeroVat: { taxCategory: 'O' as const } };
  return { enabled: true, issuer, vatPercent: 0, efactura, mail, billyou, ...wording };
}

/**
 * The payment settings and the invoicing settings together, as every reader asks for them (the PDF route, the queue, the admin pages). Read each
 * time: it is cheap, what is costly to make from them (an issuer, the link to ANAF) is kept by `queue.ts` while they are the same, and a test
 * changes the environment. Throws as each reader does.
 */
export function invoicingSettings(env: NodeJS.ProcessEnv = process.env): { billing: BillingConfig; invoicing: InvoicingConfig } {
  const billing = loadBillingConfig(env);
  return { billing, invoicing: loadInvoicingConfig(billing, env) };
}

/** The settings on their own, for the webhook and the hourly job (read each time: cheap, and a test changes the environment). */
export function loadInvoicingConfig(billing: BillingConfig, env: NodeJS.ProcessEnv = process.env): InvoicingConfig {
  const problems: string[] = [];
  const config = readInvoicingConfig(env, billing, problems);
  if (problems.length > 0) throw new ConfigError(problems);
  return config;
}

/**
 * The settings of Spine's own numbering and, where `efactura` is on, of its link to ANAF: the application registered there, the key that seals its tokens and the series. Not who the seller is: that is saved on the admin page (`seller.ts`).
 * With e-Factura off nothing is sent and no ANAF setting is asked for; the series and the address for the links to a PDF are all it needs.
 */
/** The key that signs the links to an invoice's PDF where e-Factura is off. Without the server's secret it is a problem, which `loadConfig` names once, beside its own. */
function linksKey(env: NodeJS.ProcessEnv, problems: string[]): Buffer {
  if (env.SESSION_SECRET) return serverKey('invoice-links-without-efactura', env);
  if (!problems.includes('SESSION_SECRET is not set')) problems.push('SESSION_SECRET is not set');
  return Buffer.alloc(32);
}

function readEfacturaConfig(env: NodeJS.ProcessEnv, efactura: boolean, zeroVat: ZeroVat, need: (name: string) => string, problems: string[]): EfacturaConfig {
  const series = (env.SPINE_INVOICING_SERIES ?? 'SPN').trim().toUpperCase();
  const publicUrl = `https://${need('SPINE_DOMAIN')}`;
  if (!efactura) {
    return { mode: 'test', clientId: '', clientSecret: '', redirectUri: `${publicUrl}/api/admin/efactura/callback`, key: linksKey(env, problems), series, zeroVat, publicUrl };
  }
  const mode = (env.SPINE_EFACTURA_MODE ?? 'test').trim().toLowerCase();
  if (mode !== 'test' && mode !== 'prod') problems.push(`SPINE_EFACTURA_MODE is "${mode}"; expected test or prod`);
  const rawKey = need('SPINE_EFACTURA_KEY');
  const key = Buffer.from(rawKey, 'base64');
  if (rawKey && key.length !== 32) problems.push('SPINE_EFACTURA_KEY must be 32 random bytes in base64 (openssl rand -base64 32)');
  const redirectUri = need('SPINE_EFACTURA_REDIRECT_URI');
  if (redirectUri && !redirectUri.startsWith('https://')) problems.push('SPINE_EFACTURA_REDIRECT_URI must be an https address: ANAF refuses any other');
  return { mode: mode === 'prod' ? 'prod' : 'test', clientId: need('ANAF_CLIENT_ID'), clientSecret: need('ANAF_CLIENT_SECRET'), redirectUri, key, series, zeroVat, publicUrl };
}
