import type { BillingProvider, Presentation, ProviderSettings } from './provider.js';
import { stripeProvider } from './stripe.js';

/** The payment providers: the one place that knows which adapters exist. One is active at a time (the settings'); a customer's own row says who bills it. */
export function paymentProvider(settings: ProviderSettings, presentation: Presentation): BillingProvider {
  return stripeProvider(settings, presentation);
}

export type * from './provider.js';
export { MANAGE_ACTIONS } from './provider.js';
