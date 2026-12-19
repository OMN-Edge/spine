import type { FastifyBaseLogger } from 'fastify';
import { getAccountsStore } from 'spine-core/store/index.js';
import type { AppMetric } from 'spine-core/store/types.js';

/**
 * What an app used, counted for billing it later (docs/integrations.md, "What an app uses"): the routes an app calls add to its month here. A count
 * that fails is logged and never fails the request: what the app asked for was done, and a lost count costs the operator, not the clinic.
 */
export const monthOf = (at: Date = new Date()) => at.toISOString().slice(0, 7);

export async function countUse(log: FastifyBaseLogger, appId: string, amounts: Partial<Record<AppMetric, number>>, grantId?: string): Promise<void> {
  const month = monthOf();
  try {
    const store = getAccountsStore();
    await store.apps.count(appId, month, amounts);
    if (grantId) await store.apps.countPerson(appId, month, grantId);
  } catch (err) {
    log.warn({ err: (err as Error).message, app: appId }, 'an app’s use was not counted');
  }
}

/** The months a page shows: this one and the eleven before it. */
export const usageSince = (now: Date = new Date()) => monthOf(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11, 1)));
