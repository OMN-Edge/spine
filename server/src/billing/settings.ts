import { ConfigError } from 'spine-core/config.js';
import { isSafeAddress } from './address.js';

/**
 * The settings of Spine's plans: whether there are any (`SPINE_BILLING`), where the billing service is and the two secrets it gave this app (`SPINE_BILLING_URL`,
 * `SPINE_BILLING_KEY`, `SPINE_BILLING_EVENTS_SECRET`), and whether Spine mails a buyer their invoice. Prices, invoices, codes, refunds and the payment provider are the service's own
 * settings, on its dashboard. Light enough for the relay, which applies plans and calls no billing.
 */
export interface BillingSettings {
  /** Where the service answers, with no trailing slash: a setting, since a sandbox and the live service are two addresses. */
  url: string;
  key: string;
  eventsSecret: string;
}

/** Whether plans are on (`SPINE_BILLING=on`): a self-hosted or private instance leaves it off, and nothing then limits an account but the instance's own ceilings. */
export const billingOn = (env: NodeJS.ProcessEnv = process.env): boolean => (env.SPINE_BILLING ?? 'off').trim().toLowerCase() === 'on';

/** The settings that are billing's secrets: the relay is kept from them, and warns at start-up if it has one. */
export const BILLING_SECRETS: readonly string[] = ['SPINE_BILLING_KEY', 'SPINE_BILLING_EVENTS_SECRET'];

/** The secrets of the billing Spine used to run itself. A machine that was updated may still have them in its `.env`: the relay is kept from them too. */
export const RETIRED_SECRETS: readonly string[] = ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', 'BILLYOU_API_KEY', 'ANAF_CLIENT_SECRET', 'SPINE_EFACTURA_KEY'];

/** The settings of the billing Spine used to run itself: a server that still has one is told at start-up, since nothing reads it any more and a secret among them should not stay on the machine. */
export const RETIRED_SETTINGS: readonly string[] = [...RETIRED_SECRETS, 'SPINE_PAYMENT_PROVIDER', 'SPINE_BILLING_PROVIDER', 'SPINE_INVOICING_PROVIDER', 'SPINE_INVOICING_SERIES', 'BILLYOU_SERIES_ID', 'SPINE_EFACTURA', 'SPINE_EFACTURA_MODE', 'SPINE_EFACTURA_REDIRECT_URI', 'SPINE_INVOICING_VAT_NOTE', 'SPINE_INVOICING_VAT_NOTE_EN', 'ANAF_CLIENT_ID'];
export const retiredSettings = (env: NodeJS.ProcessEnv = process.env): string[] => RETIRED_SETTINGS.filter(name => (env[name] ?? '').trim() !== '');

/** Whether Spine mails the buyer when an invoice or a credit note is made (`SPINE_INVOICING_MAIL`, on unless off). */
export function invoiceMailOn(env: NodeJS.ProcessEnv = process.env, problems?: string[]): boolean {
  const raw = (env.SPINE_INVOICING_MAIL ?? '').trim().toLowerCase();
  if (raw !== '' && raw !== 'on' && raw !== 'off') problems?.push(`SPINE_INVOICING_MAIL is "${raw}"; expected on or off`);
  return raw !== 'off';
}

/** The address, or what is wrong with it: https (the key goes with every call), or plain http to this machine (by the names the service's client takes, `address.ts`); an origin alone, since the calls' paths are added to it. */
function readUrl(raw: string, problems: string[]): string {
  let url: URL;
  try { url = new URL(raw); } catch { problems.push('SPINE_BILLING_URL is not an address'); return ''; }
  const named = url.username !== '' || url.password !== '';
  if (!named && !isSafeAddress(url)) problems.push('SPINE_BILLING_URL must be https (or http to localhost or 127.0.0.1)');
  if (named || url.search || url.hash || url.pathname !== '/') problems.push('SPINE_BILLING_URL must be an address alone, such as https://billing.example.com');
  return url.origin;
}

/** The settings, with every problem added to `problems`; null where plans are off. */
export function readSettings(env: NodeJS.ProcessEnv, problems: string[]): BillingSettings | null {
  if (!billingOn(env)) return null;
  const need = (name: string): string => {
    const value = (env[name] ?? '').trim();
    if (value === '') problems.push(`${name} is required when SPINE_BILLING=on`);
    return value;
  };
  const raw = need('SPINE_BILLING_URL');
  return { url: raw === '' ? '' : readUrl(raw, problems), key: need('SPINE_BILLING_KEY'), eventsSecret: need('SPINE_BILLING_EVENTS_SECRET') };
}

/** Checks the settings with the server's own at start-up (`loadConfig`): every problem is added to `problems`, and the process does not start with any (P3). */
export function checkBillingSettings(env: NodeJS.ProcessEnv, instance: 'public' | 'private', problems: string[]): { enabled: boolean } {
  const raw = (env.SPINE_BILLING ?? 'off').trim().toLowerCase();
  if (raw !== '' && raw !== 'on' && raw !== 'off') problems.push(`SPINE_BILLING is "${raw}"; expected on or off`);
  if (raw !== 'on') return { enabled: false };
  // A private deployment is for the people its administrator lets in; nobody pays to be in it.
  if (instance === 'private') problems.push('SPINE_BILLING=on does not go with SPINE_INSTANCE=private: a private deployment has no plans to buy');
  readSettings(env, problems);
  invoiceMailOn(env, problems);
  return { enabled: true };
}

/** The settings now (read each time: cheap, and a test changes the environment). Throws where they cannot be read, as the start-up check would, and where plans are off. */
export function settingsNow(env: NodeJS.ProcessEnv = process.env): BillingSettings {
  const problems: string[] = [];
  const settings = readSettings(env, problems);
  if (!settings) throw new ConfigError(['SPINE_BILLING is off']);
  if (problems.length > 0) throw new ConfigError(problems);
  return settings;
}
