import { sellerNow } from './billing/client.js';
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
