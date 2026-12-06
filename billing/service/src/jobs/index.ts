import type { BillingContext } from '../context.js';
import { confirmWaiting } from '../domain/confirm.js';
import { processDueInvoices } from '../domain/invoicing.js';
import { watchEuThreshold } from '../domain/threshold.js';
import { endWithdrawnPlans } from '../domain/withdrawal.js';
import { watchVatCeiling } from '../domain/invoices/ceiling.js';

/**
 * Billing's work on a clock, each safe to run more than once at the same time (a row is claimed before it is worked on): asking the payment provider what it did not tell, ending
 * the plans withdrawn from, issuing the invoices that are owed (and asking ANAF what it decided), and watching the EU threshold and the ceiling for VAT registration. In-process the
 * app's hourly work runs them; the service of step 2 runs them itself (`BILLING_JOBS=on`).
 */
export interface BillingJob { name: string; run: (ctx: BillingContext) => Promise<unknown> }

export const BILLING_JOBS: BillingJob[] = [
  // A purchase or a renewal the payment provider's message has not told of: asked of the provider; the operator is told of a purchase unconfirmed after a day.
  { name: 'asking the payment provider what it did not tell', run: ctx => (ctx.settings.enabled ? confirmWaiting(ctx, ctx.settings) : Promise.resolve(0)) },
  { name: 'ending the plans withdrawn from', run: ctx => endWithdrawnPlans(ctx) },
  // The invoices owed for payments whose first try did not finish; nothing where billing is off.
  { name: 'issuing the invoices that are owed', run: ctx => processDueInvoices(ctx) },
  // Sales to consumers in other EU countries against the yearly threshold: the operator is told at 70% and 90%.
  { name: 'watching the EU sales threshold', run: ctx => watchEuThreshold(ctx) },
  // The turnover of the year against the ceiling of art. 310 that makes the company a VAT payer: told at 70%, 90% and when it is reached; nothing once registered.
  { name: 'watching the ceiling for VAT registration', run: ctx => watchVatCeiling(ctx) },
];
