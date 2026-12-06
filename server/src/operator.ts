import { billing } from './billing/client.js';
import { billingOn } from './billing/settings.js';
import { operatorInfo, type OperatorInfo } from './legal.js';

/** Who runs this instance, for the footer, the terms and the pricing page: the saved seller where billing is on, and nobody where it is off (a self-hosted instance names no company). */
export async function currentOperator(env: NodeJS.ProcessEnv = process.env): Promise<OperatorInfo | null> {
  if (!billingOn(env)) return null;
  return operatorInfo(await billing().seller(), env);
}
