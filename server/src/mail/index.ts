import { loadMailConfig } from '../config.js';
import { createBrevoMailer } from './adapters/brevo.js';
import { createNoneMailer } from './adapters/none.js';
import { createOutboxMailer } from './adapters/outbox.js';
import { MailerConfigError, type Mailer, type MailerConfig, type MailerFactory, type MailMessage } from './types.js';
import { logger } from 'spine-core/logger.js';
import { reasonOf } from '../failure.js';

/** A registry, as for the LLM and store interfaces: a provider is one entry and one file. */
const ADAPTERS = {
  none: createNoneMailer,
  brevo: createBrevoMailer,
  outbox: createOutboxMailer,
} satisfies Record<string, MailerFactory>;

export const MAILERS = Object.keys(ADAPTERS);

/** Pure: validates its config and returns a mailer. Testable with a literal. */
export function createMailer(config: MailerConfig): Mailer {
  const factory = (ADAPTERS as Record<string, MailerFactory | undefined>)[config.adapter];
  if (!factory) {
    throw new MailerConfigError(
      `unknown SPINE_MAILER "${config.adapter}"; expected one of ${MAILERS.join(', ')}`,
    );
  }
  return factory(config);
}

let _mailer: Mailer | null = null;

/** Reads config on first use and memoizes. */
export function getMailer(): Mailer {
  if (!_mailer) _mailer = createMailer(loadMailConfig());
  return _mailer;
}

/**
 * Sends a mail whose failure nobody waits on. With no mailer it sends nothing; a failure leaves a line with what it was and why, never the message,
 * which may hold a live link (S9). Resolves whether it was sent, so a caller that counts or marks can.
 */
export async function sendQuietly(message: MailMessage, what: string, detail: Record<string, unknown> = {}): Promise<boolean> {
  const mailer = getMailer();
  if (!mailer.enabled) return false;
  try {
    await mailer.send(message);
    return true;
  } catch (err) {
    logger.warn(`could not send ${what}`, { ...detail, reason: reasonOf(err) });
    return false;
  }
}

/** Tests only. */
export function resetMailer(replacement: Mailer | null = null): void {
  _mailer = replacement;
}

export * from './types.js';
