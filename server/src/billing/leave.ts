import { logger } from 'spine-core/logger.js';
import { getAccountsStore } from 'spine-core/store/index.js';
import { billing, BillingError, forgetCustomer } from './client.js';
import { appsLeaveBilling } from './clinics.js';
import { billingOn } from './settings.js';

/** Why an account cannot be deleted yet: its withdrawal waits to be paid back (`withdrawal_open`), or billing did not answer (`billing_unreachable`). Nothing was deleted. */
export class BillingHolds extends Error {
  constructor(readonly code: 'withdrawal_open' | 'billing_unreachable') {
    super(code === 'withdrawal_open' ? 'the last purchase is being paid back: the account can be deleted once it has been' : 'the billing service did not answer, so the account was not deleted; try again in a moment');
  }
}
/** What a route answers it with. */
export const holdsReply = (err: BillingHolds): { status: 409 | 503; body: { error: string; code: string } } => ({ status: err.code === 'withdrawal_open' ? 409 : 503, body: { error: err.message, code: err.code } });

/**
 * The account leaves billing, before anything of it is removed here: a plan still running ends, and its card, address and billing details are deleted there and at the payment
 * provider; the invoices stay, as the law asks. Asked for every account, since a payment page that was opened and left keeps an address too; asking twice is the same as once. Refused
 * while a withdrawal waits for its refund, which needs the card. The payers of the clinic apps it registered leave after it (`clinics.ts`). Throws `BillingHolds` where the account must stay for now, so nobody goes on being charged by an account that is gone.
 */
export async function leaveBilling(userId: string): Promise<void> {
  if (!billingOn()) return;
  try {
    await billing().deleteCustomer(userId).catch((err: unknown) => {
      // 404: the company has no payment provider there yet, so nothing was sold; 410: it left already (a deletion that stopped half way, run again).
      if (!(err instanceof BillingError && (err.status === 404 || err.status === 410))) throw err;
    });
    await appsLeaveBilling(getAccountsStore(), userId);
  } catch (err) {
    if (err instanceof BillingError && err.body.code === 'withdrawal_open') throw new BillingHolds('withdrawal_open');
    logger.warn('an account could not leave billing', { account: userId, reason: err instanceof Error ? err.message : String(err) });
    throw new BillingHolds('billing_unreachable');
  } finally {
    forgetCustomer(userId);
  }
}
