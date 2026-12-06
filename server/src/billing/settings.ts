import { billingIsOn, readSettings, SECRET_SETTINGS, type BillingSettings } from 'billing-service/settings.js';
import { ConfigError } from 'spine-core/config.js';
import { serverKey } from '../config.js';

/**
 * The client's settings: whether Spine has plans at all, its own invoicing mail, and, while billing runs in this process, billing's settings read from the same environment (their
 * names are the ones the live service has always had; step 2 of docs/billing-service.md replaces them with `SPINE_BILLING_URL` and the app's key). Light enough for the relay,
 * which applies plans and talks to no provider.
 */
/** Whether plans are on (`SPINE_BILLING=on`): a self-hosted or private instance leaves it off, and nothing then limits an account but the instance's own ceilings. */
export const billingOn = (env: NodeJS.ProcessEnv = process.env): boolean => billingIsOn(env);

/** The settings that are billing's secrets: a process that is not the server (the relay) refuses to start with any of them. */
export const BILLING_SECRETS: readonly string[] = SECRET_SETTINGS;

/** Spine's own invoicing setting: whether it mails the buyer when an invoice or a credit note is made (`SPINE_INVOICING_MAIL`, on unless off). */
export function invoiceMailOn(env: NodeJS.ProcessEnv = process.env, problems?: string[]): boolean {
  const raw = (env.SPINE_INVOICING_MAIL ?? '').trim().toLowerCase();
  if (raw !== '' && raw !== 'on' && raw !== 'off') problems?.push(`SPINE_INVOICING_MAIL is "${raw}"; expected on or off`);
  return raw !== 'off';
}

const instanceOf = (env: NodeJS.ProcessEnv): 'public' | 'private' => ((env.SPINE_INSTANCE ?? 'public') === 'private' ? 'private' : 'public');

/** Checks billing's settings with the server's own at start-up (`loadConfig`): every problem is added to `problems`, and the process does not start with any (P3). */
export function checkBillingSettings(env: NodeJS.ProcessEnv, instance: 'public' | 'private', problems: string[]): { enabled: boolean } {
  const settings = readSettings(env, { instance, linksKey: () => linksKey(env) }, problems);
  if (billingOn(env)) invoiceMailOn(env, problems);
  return { enabled: settings.enabled };
}

/** The key the company's own numbering signs its links with where e-Factura is off: made from the server's secret, which the server's own check requires. */
const linksKey = (env: NodeJS.ProcessEnv): Buffer => (env.SESSION_SECRET ? serverKey('billing-links', env) : Buffer.alloc(32));

/** Billing's settings now (read each time: cheap, and a test changes the environment). Throws where the payments' settings cannot be read, as the start-up check would. */
export function settingsNow(env: NodeJS.ProcessEnv = process.env): BillingSettings {
  const problems: string[] = [];
  // What is wrong with the invoicing's settings turns the invoicing off, not the plans (the checklist says why); at start-up both stop the process.
  const settings = readSettings(env, { instance: instanceOf(env), linksKey: () => linksKey(env) }, problems, []);
  if (problems.length > 0) throw new ConfigError(problems);
  return settings;
}

