import type { FastifyReply } from 'fastify';
import { logger } from 'spine-core/logger.js';
import { BillingError } from '../billing/client.js';
import { reasonOf } from '../failure.js';

/** What the routes that ask billing answer alike: an account's plan (`billing.ts`) and an app's clinics (`clinic-billing.ts`). */
export const NO_PLANS = { error: 'this instance has no plans' };
/** Billing did not answer, or answered that it could not: said as such, so the page can say "try again" rather than that something broke. */
export const UNREACHABLE = { error: 'the billing service did not answer; try again in a moment', code: 'billing_unreachable' };

/** A refusal of billing's, passed on with its status and its code; one that says the service or its key is at fault (401, 5xx), or no answer at all, is `UNREACHABLE`. Null where the refusal was sent: the caller returns the reply. */
export async function asking<T>(reply: FastifyReply, call: () => Promise<T>): Promise<{ value: T } | null> {
  // Null, never the reply itself: a reply is a thenable, and awaiting one gives nothing back to tell a refusal by.
  try { return { value: await call() }; } catch (err) {
    if (err instanceof BillingError && err.status >= 400 && err.status < 500 && err.status !== 401) reply.status(err.status).send({ error: err.body.error, ...(err.body.code ? { code: err.body.code } : {}) });
    else {
      logger.warn('billing did not answer', { reason: reasonOf(err) });
      reply.status(502).send(UNREACHABLE);
    }
    return null;
  }
}

/** The PDF of an invoice, shown in the browser and kept by nothing on the way. */
export const sendInvoicePdf = (reply: FastifyReply, pdf: Uint8Array | null): FastifyReply => (pdf
  ? reply.header('Cache-Control', 'private, no-store').header('Content-Type', 'application/pdf').header('Content-Disposition', 'inline; filename="invoice.pdf"').send(Buffer.from(pdf))
  : reply.status(404).send({ error: 'not found' }));
