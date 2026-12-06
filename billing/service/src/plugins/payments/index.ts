import type { BillingProvider, Presentation, ProviderId, ProviderSettings } from './provider.js';
import { stripeProvider } from './stripe.js';

/** The payment providers by the id the settings give: the one place that knows which adapters exist. One is active at a time (the settings'); a customer's own row says who bills it. */
export const PAYMENTS: { [K in ProviderId]: (settings: ProviderSettings, presentation: Presentation) => BillingProvider } = {
  stripe: stripeProvider,
};

export function paymentProvider(settings: ProviderSettings, presentation: Presentation): BillingProvider {
  return PAYMENTS[settings.provider](settings, presentation);
}

export type * from './provider.js';
export { MANAGE_ACTIONS } from './provider.js';
