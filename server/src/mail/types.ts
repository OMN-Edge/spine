/**
 * The mailer interface. It exists for account messages only: verifying an address,
 * recovering an account, a notice of a new sign-in or a changed security setting, and
 * a request waiting for approval. Nothing else in the application sends mail.
 *
 * There is deliberately no attachment field and no way to add one. Mail carries a
 * recipient address, a link and when an account event happened, never
 * document text, a summary or a field (SECURITY.md P8) — and omitting the capability is what keeps a medical
 * document from one day leaving by accident.
 */
export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  /** The same message laid out (mail/layout.ts). Optional: a mail without it goes as text alone. */
  html?: string;
  /** Where a reply goes: the operator's address (`SPINE_OPERATOR_CONTACT`), since the sender's is not read. */
  replyTo?: string;
  /**
   * The two headers that let a mail program stop the mails that can be stopped from its own bar (`List-Unsubscribe` and `List-Unsubscribe-Post`, RFC 8058).
   * Only these: a message names no other header.
   */
  unsubscribe?: { url: string };
}

export interface Mailer {
  /** False for the `none` adapter. Callers check this rather than catching a throw. */
  readonly enabled: boolean;
  /** Rejects on any failure, with `MailRefusedError` where the provider says the message itself is at fault; the caller decides what the user is told. */
  send(message: MailMessage): Promise<void>;
}

export interface MailerConfig {
  adapter: string;
  apiKey?: string;
  /** `name@example.com` or `Display Name <name@example.com>`. */
  sender?: string;
  /** The file the `outbox` adapter writes to. */
  outbox?: string;
  /** Injectable for tests. */
  fetchImpl?: typeof fetch;
}

export type MailerFactory = (config: MailerConfig) => Mailer;

/** The provider refused the message itself, as it is (an address it does not take): sending the same again would be refused again. Any other failure may pass. */
export class MailRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MailRefusedError';
  }
}

export class MailerConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MailerConfigError';
  }
}

export class MailerDisabledError extends Error {
  constructor() {
    super('no mailer is configured (SPINE_MAILER=none)');
    this.name = 'MailerDisabledError';
  }
}
