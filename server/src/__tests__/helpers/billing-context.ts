import { readSettings, type PaymentSettings } from 'billing-service/settings.js';
import { paymentProvider } from 'billing-service/plugins/payments/index.js';
import type { Core } from 'billing-service/context.js';
import { logger } from 'spine-core/logger.js';
import { spineProfile } from '../../billing/client.js';
import { billingStore } from '../../billing/store.js';
import { alertBilling } from '../../staff/notices.js';

/** What billing's domain code runs with in a test: the store this process keeps, the log, and the operator's alerts as Spine sends them (a test may mock `alertBilling`). */
export const testCore = (): Core => ({ store: billingStore(), log: logger, alert: (subject, lines) => alertBilling(subject, lines) });

/** The payment settings billing reads from an environment, as a test gives it (the invoicing's settings are not asked for). */
export function paymentSettings(env: NodeJS.ProcessEnv): PaymentSettings {
  const problems: string[] = [];
  const settings = readSettings(env, { instance: 'public', linksKey: () => Buffer.alloc(32) }, problems, []);
  if (!settings.enabled) throw new Error(`billing is off: ${problems.join('; ')}`);
  return settings.payment;
}

/** The payment provider for those settings, with Spine's return pages and words. */
export const providerFor = (settings: PaymentSettings) => paymentProvider(settings, spineProfile().presentation);

/** The payments' settings as the start-up check reads them, its problems in `problems` (the invoicing's are left out): `{ enabled: false }` where billing is off. */
export function paymentConfig(env: NodeJS.ProcessEnv, instance: 'public' | 'private', problems: string[]): ({ enabled: true } & PaymentSettings) | { enabled: false } {
  const settings = readSettings(env, { instance, linksKey: () => Buffer.alloc(32) }, problems, []);
  return settings.enabled ? { enabled: true, ...settings.payment } : { enabled: false };
}
