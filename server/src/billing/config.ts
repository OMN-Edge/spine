import { ConfigError } from 'spine-core/config.js';

/**
 * Billing is off unless `SPINE_BILLING=on`, and a self-hosted or private instance leaves it off: nothing then limits an account but the
 * instance's own ceilings (`vaultLimits`, `sharedLimits`, the relay's daily calls). On, it needs the payment provider's settings, all of
 * them, or the process does not start (P3). The provider is Stripe, which takes the payment; what is sold and for how much is the operator's catalog (`plans/products.ts`), never a setting; the operator is the seller and issues the invoices;
 * this server never sees a card (`docs/billing.md`).
 */
export type BillingConfig =
  | { enabled: false }
  | {
      enabled: true;
      /** Who takes the payments (`SPINE_PAYMENT_PROVIDER`, `provider.ts`): one at a time. */
      provider: 'stripe';
      environment: 'sandbox' | 'production';
      apiKey: string;
      webhookSecret: string;
    };

interface ProviderSettings { key: string; secret: string }

const STRIPE_SETTINGS: ProviderSettings = {
  key: 'STRIPE_SECRET_KEY', secret: 'STRIPE_WEBHOOK_SECRET',
};

export function readBillingConfig(env: NodeJS.ProcessEnv, instance: 'public' | 'private', problems: string[]): BillingConfig {
  const raw = (env.SPINE_BILLING ?? 'off').toLowerCase();
  if (raw !== 'on' && raw !== 'off') problems.push(`SPINE_BILLING is "${raw}"; expected on or off`);
  if (raw !== 'on') return { enabled: false };

  // A private deployment is for the people its administrator lets in; nobody pays to be in it.
  if (instance === 'private') problems.push('SPINE_BILLING=on does not go with SPINE_INSTANCE=private: a private deployment has no plans to buy');

  // It was called SPINE_BILLING_PROVIDER, which read as if it were the invoicing's: a process that still has the old name says so.
  if ((env.SPINE_BILLING_PROVIDER ?? '').trim() !== '') problems.push('SPINE_BILLING_PROVIDER is now SPINE_PAYMENT_PROVIDER (stripe)');
  const provider = (env.SPINE_PAYMENT_PROVIDER ?? 'stripe').trim().toLowerCase();
  if (provider !== 'stripe') problems.push(`SPINE_PAYMENT_PROVIDER is "${provider}"; the only provider is stripe`);
  // The provider's settings have their own names, written out so a name in the documents can be found in the code.
  const names = STRIPE_SETTINGS;

  const need = (name: string): string => {
    const value = (env[name] ?? '').trim();
    if (!value) problems.push(`SPINE_BILLING=on needs ${name}`);
    return value;
  };
  const apiKey = need(names.key);
  // The key says its own mode: `sk_test_`/`rk_test_` is the sandbox, `sk_live_`/`rk_live_` charges.
  const environment = /^(sk|rk)_test_/.test(apiKey) ? 'sandbox' : /^(sk|rk)_live_/.test(apiKey) ? 'production' : '';
  if (apiKey && !environment) problems.push('STRIPE_SECRET_KEY must be a Stripe secret or restricted key (sk_test_, rk_test_, sk_live_ or rk_live_)');


  return {
    enabled: true,
    provider: 'stripe',
    environment: environment === 'production' ? 'production' : 'sandbox',
    apiKey,
    webhookSecret: need(names.secret),
  };
}

/** Whether plans are on, and nothing else: for a process (the relay) that applies them but does not talk to the payment provider. */
export const billingOn = (env: NodeJS.ProcessEnv = process.env): boolean => (env.SPINE_BILLING ?? 'off').toLowerCase() === 'on';

/** The billing settings on their own, for the routes and the relay (read each time: they are cheap, and a test changes the environment). */
export function loadBillingConfig(env: NodeJS.ProcessEnv = process.env): BillingConfig {
  const problems: string[] = [];
  const config = readBillingConfig(env, (env.SPINE_INSTANCE ?? 'public') === 'private' ? 'private' : 'public', problems);
  if (problems.length > 0) throw new ConfigError(problems);
  return config;
}

/** Whether a purchase here needs the billing details first: wherever there are plans. The payment provider's page is not where a buyer is described: the invoice, and the PDF the buyer is given, are made from what the app collected, whichever service issues it. */
export function needsDetails(config: BillingConfig): boolean {
  return config.enabled;
}
