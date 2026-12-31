import { randomUUID } from 'node:crypto';
import { verifyEvent } from '@omn-edge/onorat-client';
import { getAccountsStore } from 'spine-core/store/index.js';
import { logger } from 'spine-core/logger.js';
import { reasonOf } from '../failure.js';
import { onBillingEvent } from './events.js';
import { settingsNow } from './settings.js';

export { SIGNATURE_HEADER } from '@omn-edge/onorat-client';

/** Whose the claims on an event being applied are: no account's. */
const CLAIMS = 'billing-events';
/** How long one delivery may take before another may apply the event: the service gives up on an answer after ten seconds. */
const CLAIM_MS = 60_000;

/**
 * One delivery of the billing service's (`POST /api/billing/events`): the signature checked over the body exactly as it came, an event applied before answered as done, and the rest
 * applied (`events.ts`) and then noted, so one that failed is sent again. Two deliveries of an event at once are kept apart by a claim: the second is told to come back.
 */
export async function receiveEvent(signature: string | undefined, body: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const event = verifyEvent(settingsNow().eventsSecret, signature, body);
  if (!event || typeof event.id !== 'string' || event.id === '' || event.id.length > 200) return { status: 400, body: { error: 'the signature is missing, wrong or out of date' } };
  const store = getAccountsStore();
  if (await store.billingEvents.seen(event.id)) return { status: 200, body: { ok: true, repeated: true } };
  const claim = randomUUID();
  const started = Date.now();
  if (!(await store.usage.claimWork(CLAIMS, event.id, claim, new Date(started + CLAIM_MS).toISOString(), new Date(started).toISOString()))) {
    return { status: 503, body: { error: 'this event is being applied' } };
  }
  try {
    // Looked at again under the claim: the delivery that held it before may have finished in between.
    if (await store.billingEvents.seen(event.id)) return { status: 200, body: { ok: true, repeated: true } };
    await onBillingEvent(event);
    await store.billingEvents.record(event.id, new Date().toISOString());
    return { status: 200, body: { ok: true } };
  } catch (err) {
    logger.error('an event of billing could not be applied; it comes again', { event: event.id, type: event.type, reason: reasonOf(err) });
    return { status: 500, body: { error: 'the event could not be applied' } };
  } finally {
    await store.usage.releaseWork(CLAIMS, event.id, claim, new Date().toISOString());
  }
}

/** The ids are kept for ninety days; the service stops sending an event long before. */
const KEEP_MS = 90 * 86_400_000;
export const forgetOldEvents = (now = Date.now()): Promise<number> => getAccountsStore().billingEvents.prune(new Date(now - KEEP_MS).toISOString());
