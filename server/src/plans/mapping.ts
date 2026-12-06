import { subscriptionEntitles } from 'spine-core/billing/plans.js';
import type { Addon } from './addons.js';

/**
 * What Spine's products are for, as billing asks it (`PlanMapping` of `billing-service/context.ts`): the plan a subscription's products say it is (the family plan or Essential if
 * one of them is there, else Premium), what a payment bought once (the page top-up), which product is the founding price, and whether a subscription gives its plan now. Billing
 * asks through the interface and names none of this; what follows from a purchase (an invitation's reward, a founding place, the mails) is Spine's reaction to its events (`billing/events.ts`).
 */
export const spinePlans = {
  planOf: (products: string[]): string => (products.includes('family') ? 'family' : products.includes('essential') ? 'essential' : 'premium'),
  addonOf: (products: string[]): Addon | null => (products.includes('page_topup') ? 'page_topup' : null),
  capped: (products: string[]): boolean => products.includes('founding'),
  entitles: (subscription: { status: string; current_period_end: string | null }, now: Date): boolean => subscriptionEntitles(subscription, now),
};
