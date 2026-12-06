import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Subscription } from './types.js';

/**
 * What billing tells an app happened (docs/billing-service.md, "Events to the app"): sent from an outbox to the app's webhook, signed with the app's secret, retried until the app
 * answers 2xx, each with an `id` the app uses to ignore a repeat. The app reacts in its own terms: its copy of the subscription, what a plan gives, its own mails.
 */
export type SubscriptionChange = 'started' | 'renewed' | 'plan_changed' | 'payment_failed' | 'paused' | 'resumed' | 'ended';

/** What a payment bought: a plan (a subscription's payment) or a thing bought once, by the app's own names. */
export type Bought = { kind: 'plan'; plan: string } | { kind: 'addon'; addon: string; quantity: number };

/** What a payment was for, as an invoice's mail says it: a plan bought, a thing bought once, a renewal, or a move to another plan charged now. */
export type PaymentReason = 'purchase' | 'once' | 'renewal' | 'change';

interface Envelope<T extends string, D> { id: string; type: T; /** When it happened (ISO). */ at: string; data: D }

export type BillingEvent =
  /** The customer's subscription is now `subscription`; `changes` says what moved (empty where only a detail did). */
  | Envelope<'subscription.changed', { customer: string; subscription: Subscription; changes: SubscriptionChange[] }>
  /** A payment went through. `payment` is billing's reference for it, which a refund names again. */
  | Envelope<'payment.succeeded', { customer: string; payment: string; bought: Bought }>
  /** A payment was paid back, in whole or in part: `amount_minor` this time, of `paid_minor` paid (null where the provider did not say). */
  | Envelope<'payment.refunded', { customer: string | null; payments: string[]; amount_minor: number; paid_minor: number | null; currency: string }>
  /** An invoice or a credit note was made for the customer: what for and its total, as the document says; and for an invoice of a plan, its next payment. */
  | Envelope<'invoice.made', {
      customer: string; number: string; credit: boolean; reason: PaymentReason | null; what: string | null; total_minor: number | null; currency: string | null;
      next_payment: { minor: number; currency: string; at: string | null } | null;
      /** A credit note that follows a withdrawal paid back in the last two days (whose own mail already said so). */
      after_withdrawal: boolean;
    }>
  /** The operator decided a withdrawal: paid back this much. */
  | Envelope<'withdrawal.decided', { customer: string; refunded_minor: number; currency: string }>;

export type EventType = BillingEvent['type'];

/** The header an event is signed in: `t=<unix seconds>,v1=<hex HMAC-SHA256 of "t.body" with the app's secret>`. */
export const SIGNATURE_HEADER = 'Billing-Signature';
/** How old a signature may be, either way, before it is refused (a delivery replayed later). */
export const TOLERANCE_S = 300;

/** The header for a body, as billing signs it. */
export function signEvent(secret: string, body: string, now = Date.now()): string {
  const t = Math.floor(now / 1000);
  return `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;
}

/**
 * Checks an event's signature over the body exactly as it came, and reads it: the event, or null where the signature is missing, wrong or out of date, or the body is not an event.
 * The app answers 2xx only to an event it has applied (or seen before), so billing sends again what it has not.
 */
export function verifyEvent(secret: string, header: string | null | undefined, body: string, now = Date.now()): BillingEvent | null {
  if (!secret || !header) return null;
  const parts = new Map(header.split(',').map(p => { const i = p.indexOf('='); return [p.slice(0, i).trim(), p.slice(i + 1).trim()] as const; }));
  const t = Number(parts.get('t'));
  const given = parts.get('v1') ?? '';
  if (!Number.isInteger(t) || Math.abs(now / 1000 - t) > TOLERANCE_S || !/^[0-9a-f]{64}$/.test(given)) return null;
  const expected = createHmac('sha256', secret).update(`${t}.${body}`).digest();
  if (!timingSafeEqual(expected, Buffer.from(given, 'hex'))) return null;
  try {
    const event = JSON.parse(body) as BillingEvent;
    return event && typeof event.id === 'string' && typeof event.type === 'string' && event.data && typeof event.data === 'object' ? event : null;
  } catch { return null; }
}
