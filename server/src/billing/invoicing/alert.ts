import { logger } from 'spine-core/logger.js';
import { alertJob } from '../../staff/notices.js';
import { reasonOf } from '../../failure.js';

/**
 * Tells the operator of something about the invoices that only a person can mend: in the log, and by mail where `SPINE_ALERT_EMAIL` names an address and there is a
 * mailer (the address the fair-use alerts go to). Only references and the service's words, never a buyer. Never throws: an alert that cannot be sent is a log line.
 */
export async function alertOperator(subject: string, lines: string[]): Promise<void> {
  try {
    // To billing's people and the alert address, within their hours (staff/notices.ts): references and the service's words, never a buyer.
    await alertJob('billing', subject, lines, '/admin/billing/invoices');
  } catch (err) {
    logger.warn('an alert to the operator could not be sent', { reason: reasonOf(err) });
  }
}
