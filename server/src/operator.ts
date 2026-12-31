import { sellerKnown, sellerNow } from './billing/client.js';
import { billingOn } from './billing/settings.js';
import { operatorInfo, type OperatorInfo } from './legal.js';
import { logger } from 'spine-core/logger.js';
import { reasonOf } from './failure.js';

/** Who runs this instance, for the footer, the terms and the pricing page: the seller saved at the billing service where billing is on, and nobody where it is off (a self-hosted instance names no company). */
export async function currentOperator(env: NodeJS.ProcessEnv = process.env): Promise<OperatorInfo | null> {
  if (!billingOn(env)) return null;
  // A page is drawn without the company rather than not at all where the service does not answer and nothing was read before.
  const seller = await sellerNow().catch(err => { logger.warn('billing did not say who sells', { reason: reasonOf(err) }); return null; });
  return operatorInfo(seller, env);
}

/** The same for the sign-in page, which waits for no other service: who sells where it is known already, and nobody until it is (it is asked for at start-up, and again behind each answer). */
export const operatorKnown = (env: NodeJS.ProcessEnv = process.env): OperatorInfo | null => (billingOn(env) ? operatorInfo(sellerKnown() ?? null, env) : null);
