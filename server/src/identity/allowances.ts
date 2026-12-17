import type { AccountsStore } from 'spine-core/store/index.js';
import { adminEmails } from '../config.js';

/**
 * Addresses the operator lets in before they ask, under `SPINE_REGISTRATION=approval` (SECURITY.md **M-44**). Set on the command line (`allow-signup`);
 * spent when the confirmation link of an account at that address is used, so the link, not the sign-up, decides whose the account is (**S-98**).
 */
export const ALLOWANCE_DAYS = 14;
export const ALLOWANCE_MAX_DAYS = 90;
/** The most addresses the list holds at once. */
export const ALLOWANCE_CEILING = 500;

/**
 * Called once the address is confirmed: an account that waits for approval and whose address was allowed is approved, and the allowance is spent.
 * True when it was approved here.
 */
export async function approveIfAllowed(store: AccountsStore, userId: string, now: string): Promise<boolean> {
  const user = await store.users.findById(userId);
  if (!user || user.approved !== 0 || !user.email_verified_at) return false;
  // An administrator's address is approved by an administrator, after it is confirmed (S-138): someone who signed up first with it could otherwise have it
  // the moment the person whose it is opened the wrong one of two links.
  if (adminEmails().has(user.email.toLowerCase())) return false;
  if (!(await store.allowances.take(user.email, now))) return false;
  return store.users.approve(userId, now);
}
