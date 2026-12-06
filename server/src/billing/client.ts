import type { BillingClient } from 'billing-client/index.js';
import { localClient } from 'billing-service/api/local.js';
import type { AppProfile, BillingContext } from 'billing-service/context.js';
import { BILLING_JOBS } from 'billing-service/jobs/index.js';
import type { DocumentBrand } from 'billing-service/plugins/tax/anaf/index.js';
import { publicUrl } from 'spine-core/config.js';
import { logger } from 'spine-core/logger.js';
import { billingDetailsSchema } from 'spine-core/billing/billing-details.js';
import { recipientLanguage, tm } from '../mail/i18n.js';
import { alertBilling } from '../staff/notices.js';
import { spinePlans } from '../plans/mapping.js';
import { CURRENCY, DISCOUNTABLE, PROVIDER_PREFIX, SPINE_PRODUCTS } from '../plans/products.js';
import { billingStore } from './store.js';
import { onBillingEvent } from './events.js';
import { billingOn, settingsNow } from './settings.js';

/**
 * How Spine reaches billing: one client (`billing-client`), and nothing of the payment, invoicing or tax providers behind it (docs/billing-service.md). Today the client runs billing
 * in this process (`billing-service/api/local.ts`) over Spine's own store (`store.ts`), with what billing knows of Spine (its products, what they are for, its return pages and its
 * words) and its events delivered at once to `events.ts`. Step 2 swaps this for the HTTP client of the service, with `SPINE_BILLING_URL` and the app's key; nothing else changes.
 */

/** The four vertebral bodies of the mark, in its 32-unit box (the same geometry as `web/public/favicon.svg`), for the header of an invoice. */
const MARK = [
  'M10.6 1.4H21.4Q22.5 1.4 22.5 2.5C20.99 3.14 20.99 5.46 22.5 6.1Q22.5 7.2 21.4 7.2H10.6Q9.5 7.2 9.5 6.1C11.01 5.46 11.01 3.14 9.5 2.5Q9.5 1.4 10.6 1.4Z',
  'M9.77 9.2H22.23Q23.33 9.2 23.33 10.3C21.82 10.94 21.82 13.26 23.33 13.9Q23.33 15 22.23 15H9.77Q8.67 15 8.67 13.9C10.18 13.26 10.18 10.94 8.67 10.3Q8.67 9.2 9.77 9.2Z',
  'M8.93 17H23.07Q24.17 17 24.17 18.1C22.66 18.74 22.66 21.06 24.17 21.7Q24.17 22.8 23.07 22.8H8.93Q7.83 22.8 7.83 21.7C9.34 21.06 9.34 18.74 7.83 18.1Q7.83 17 8.93 17Z',
  'M8.1 24.8H23.9Q25 24.8 25 25.9C23.49 26.54 23.49 28.86 25 29.5Q25 30.6 23.9 30.6H8.1Q7 30.6 7 29.5C8.51 28.86 8.51 26.54 7 25.9Q7 24.8 8.1 24.8Z',
];

/** What an invoice's header shows: Spine's name and mark, and the site it is served from. */
export function invoiceBrand(env: NodeJS.ProcessEnv = process.env): DocumentBrand {
  const site = env.SPINE_DOMAIN?.trim();
  return { name: 'Spine', mark: MARK, ...(site ? { site } : {}) };
}

/** The words next to the box the buyer ticks before paying: the service starts now, and the right of withdrawal ends once it is fully provided. */
export function withdrawalConsent(lang: ReturnType<typeof recipientLanguage>): string {
  return tm(lang, 'I ask for the service to start now. I understand that I lose my right of withdrawal once it has been fully provided, and that if I withdraw after it has started I pay for what has been provided until then. I have read the [terms]({terms}) and the [refund policy]({refunds}).', { terms: publicUrl('/terms'), refunds: publicUrl('/refunds') });
}

/** What billing knows of Spine (step 2 keeps it as Spine's app in billing's database). */
export function spineProfile(): AppProfile {
  return {
    products: SPINE_PRODUCTS, currency: CURRENCY, keyPrefix: PROVIDER_PREFIX, discountable: [...DISCOUNTABLE], plans: spinePlans, brand: invoiceBrand(),
    presentation: {
      // The provider's own pages for the card, the invoices and cancelling open in a tab of their own, and come back to a page that tells the tab Spine is open in and closes
      // itself (`web/src/pages/BillingReturned.tsx`): no second Spine tab, and no password asked again.
      returnUrl: (where, bought) => (where === 'done' ? publicUrl(`/checkout/done?bought=${encodeURIComponent(bought ?? 'plan')}`) : where === 'back' ? publicUrl('/plans?payment=left') : publicUrl('/billing/returned')),
      checkoutWords: language => {
        const lang = recipientLanguage({ email: '', language });
        return { consent: withdrawalConsent(lang), locale: lang !== 'en' || language === 'en' ? lang : null };
      },
      parseDetails: raw => {
        const parsed = billingDetailsSchema.safeParse(raw);
        return parsed.success ? parsed.data : null;
      },
    },
  };
}

/** The context billing runs with in this process, made for each call. */
export function billingContext(env: NodeJS.ProcessEnv = process.env): BillingContext {
  return { store: billingStore(), settings: settingsNow(env), app: spineProfile(), log: logger, alert: alertBilling, emit: onBillingEvent };
}

const client = localClient(() => billingContext());

/** The billing client. */
export const billing = (): BillingClient => client;

/** Billing's hourly work, each a job of Spine's while billing runs in this process (the service of step 2 runs its own); nothing where plans are off. */
export function billingJobs(): Array<{ name: string; run: () => Promise<unknown> }> {
  return BILLING_JOBS.map(job => ({ name: job.name, run: () => (billingOn() ? job.run(billingContext()) : Promise.resolve(0)) }));
}
