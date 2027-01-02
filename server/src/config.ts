import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';
import { checkBillingSettings } from './billing/settings.js';
import {
  ConfigError,
  readEmbeddingConfig,
  readLlmConfig,
  readParserConfig,
  readStoreConfig,
  resolveDataDir,
  type EmbeddingEnvConfig,
  type LlmEnvConfig,
  type ParserEnvConfig,
  type StoreEnvConfig,
} from 'spine-core/config.js';
import path from 'node:path';
import { isLocalInstance } from './sandbox-host.js';

/**
 * The settings only the server has: its port and secret, who may register, the mailer, how long a sign-in lasts, and what an account may
 * keep in the vault and publish as sealed shares. The settings the device shares (the model, the parser, the store, the data
 * directory) are in `core/src/config.ts`, and `loadConfig` reads them together so a bad value of any is reported at once.
 */

/** Values that have appeared in this repo or its example env file. */
const PUBLISHED_PLACEHOLDERS = new Set([
  'change-this-to-a-random-64-char-string',
  'dev-secret-change-in-production-must-be-32-chars',
]);

const MIN_SECRET_LENGTH = 32;

export type RegistrationMode = 'operator' | 'open' | 'approval';
export type InstanceKind = 'public' | 'private';

export interface MailEnvConfig {
  adapter: string;
  apiKey?: string;
  sender?: string;
  /** `outbox` only: the file each message is written to. */
  outbox?: string;
}

export interface Config {
  /** Interface Fastify binds. Loopback by default: nginx is the only public listener. */
  host: string;
  port: number;
  sessionSecret: string;
  isProduction: boolean;
  store: StoreEnvConfig;
  llm: LlmEnvConfig;
  mail: MailEnvConfig;
  parser: ParserEnvConfig;
  embeddings: EmbeddingEnvConfig;
  /** `operator`: accounts come from the CLI. `open`: anyone may register (needs a mailer). `approval`: anyone may ask for an account, which waits for the administrator. */
  registration: RegistrationMode;
  /** `private` labels the instance as a private deployment and refuses open signup (`SPINE_INSTANCE`). */
  instance: InstanceKind;
  /** Plans and payment (`SPINE_BILLING`); off unless said, and never on a private instance. Billing's own settings are checked with these (`billing/settings.ts`). */
  billing: { enabled: boolean };
}

export const REGISTRATION_MODES: readonly RegistrationMode[] = ['operator', 'open', 'approval'];

function readMailConfig(
  env: NodeJS.ProcessEnv,
  problems: string[],
): { mail: MailEnvConfig; registration: RegistrationMode; instance: InstanceKind } {
  const adapter = env.SPINE_MAILER ?? 'none';
  const mail: MailEnvConfig = {
    adapter,
    apiKey: env.BREVO_API_KEY || undefined,
    sender: env.SPINE_MAIL_SENDER || undefined,
  };

  const rawRegistration = env.SPINE_REGISTRATION ?? 'operator';
  if (!(REGISTRATION_MODES as readonly string[]).includes(rawRegistration)) {
    problems.push(`SPINE_REGISTRATION is "${rawRegistration}"; expected one of ${REGISTRATION_MODES.join(', ')}`);
  }
  const registration = ((REGISTRATION_MODES as readonly string[]).includes(rawRegistration) ? rawRegistration : 'operator') as RegistrationMode;

  const rawInstance = env.SPINE_INSTANCE ?? 'public';
  if (rawInstance !== 'public' && rawInstance !== 'private') problems.push(`SPINE_INSTANCE is "${rawInstance}"; expected public or private`);
  const instance: InstanceKind = rawInstance === 'private' ? 'private' : 'public';
  // A private deployment is for the people its administrator lets in: it never accepts open signup, by mistake or otherwise.
  if (instance === 'private' && registration === 'open') {
    problems.push('SPINE_INSTANCE=private does not accept SPINE_REGISTRATION=open: use approval (people ask, the administrator approves) or operator (the administrator creates accounts)');
  }

  // P3: open signup needs verifiable addresses, and verifying needs mail. Refuse
  // to start rather than accept accounts nobody can confirm.
  if (registration === 'open' && adapter === 'none') {
    problems.push('SPINE_REGISTRATION=open needs a mailer, but SPINE_MAILER is none (open signup verifies addresses by email)');
  }
  if (adapter === 'brevo') {
    if (!mail.apiKey) problems.push('SPINE_MAILER=brevo needs BREVO_API_KEY');
    if (!mail.sender) problems.push('SPINE_MAILER=brevo needs SPINE_MAIL_SENDER (pick a neutral name: it is visible in the recipient\'s inbox)');
    if (!env.SPINE_DOMAIN) problems.push('SPINE_MAILER=brevo needs SPINE_DOMAIN, which the links in mail point at');
  }
  // Mail written to a file is for a test copy on one's own machine: on a real address it would leave codes and links in a file nobody reads.
  if (adapter === 'outbox') {
    if (!isLocalInstance(env)) problems.push(`SPINE_MAILER=outbox writes mail to a file and is for a test copy only: SPINE_DOMAIN must be localhost or a name under .localhost or .test, not "${env.SPINE_DOMAIN}"`);
    try { mail.outbox = env.SPINE_MAIL_OUTBOX || path.join(resolveDataDir(env), 'outbox.jsonl'); } catch { problems.push('SPINE_MAILER=outbox needs SPINE_MAIL_OUTBOX or DATA_DIR, where the file goes'); }
  }
  // A second step by mail needs mail: refuse to start rather than lock everyone out at the sign-in.
  const rawEmail2fa = (env.SPINE_EMAIL_2FA ?? 'off').trim().toLowerCase();
  if (rawEmail2fa !== 'off' && rawEmail2fa !== 'required') problems.push(`SPINE_EMAIL_2FA is "${env.SPINE_EMAIL_2FA}"; expected off or required`);
  if (rawEmail2fa === 'required' && adapter === 'none') problems.push('SPINE_EMAIL_2FA=required needs a mailer, but SPINE_MAILER is none (the code is sent by email)');
  return { mail, registration, instance };
}

/** The registration mode on its own, for the account routes. */
export function loadRegistrationMode(env: NodeJS.ProcessEnv = process.env): RegistrationMode {
  const problems: string[] = [];
  const { registration } = readMailConfig(env, problems);
  if (problems.length > 0) throw new ConfigError(problems);
  return registration;
}

/** Whether this is a private deployment, for the pages that say so. */
export function loadInstanceKind(env: NodeJS.ProcessEnv = process.env): InstanceKind {
  const problems: string[] = [];
  const { instance } = readMailConfig(env, problems);
  if (problems.length > 0) throw new ConfigError(problems);
  return instance;
}

/** The addresses that may approve accounts from the app (`SPINE_ADMIN_EMAILS`, comma separated, compared lower-cased). The CLI needs none. */
export function adminEmails(env: NodeJS.ProcessEnv = process.env): Set<string> {
  return new Set((env.SPINE_ADMIN_EMAILS ?? '').split(',').map(e => e.trim().toLowerCase()).filter(Boolean));
}

/** The mail section on its own, so `getMailer()` does not depend on unrelated settings. */
export function loadMailConfig(env: NodeJS.ProcessEnv = process.env): MailEnvConfig {
  const problems: string[] = [];
  const { mail } = readMailConfig(env, problems);
  if (problems.length > 0) throw new ConfigError(problems);
  return mail;
}

/** A secret that is set: long enough, and not a value published in this repository. */
function checkSecret(name: string, secret: string, problems: string[]): void {
  if (secret.length < MIN_SECRET_LENGTH) problems.push(`${name} is ${secret.length} chars; needs at least ${MIN_SECRET_LENGTH}`);
  else if (PUBLISHED_PLACEHOLDERS.has(secret)) problems.push(`${name} is a placeholder published in this repository`);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const problems: string[] = [];

  const sessionSecret = env.SESSION_SECRET ?? '';
  if (sessionSecret.length === 0) problems.push('SESSION_SECRET is not set');
  else checkSecret('SESSION_SECRET', sessionSecret, problems);
  // Optional, but when set it signs the tokens apps check and makes every person's identifier for each app: held to the same rules.
  if (env.SPINE_OIDC_SECRET) checkSecret('SPINE_OIDC_SECRET', env.SPINE_OIDC_SECRET, problems);

  const rawPort = env.PORT ?? '3000';
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    problems.push(`PORT is "${rawPort}"; needs an integer 1-65535`);
  }

  const stateKb = env.SPINE_BACKBONE_STATE_KB;
  if (stateKb !== undefined && stateKb.trim() !== '' && !(Number.isInteger(Number(stateKb)) && Number(stateKb) >= 1 && Number(stateKb) <= BACKBONE_STATE_KB_MAX)) {
    problems.push(`SPINE_BACKBONE_STATE_KB is "${stateKb}"; needs an integer 1-${BACKBONE_STATE_KB_MAX} (kilobytes)`);
  }

  for (const [name, max] of [['SPINE_BACKBONE_DEPOSIT_SESSION_MB', 1_048_576], ['SPINE_BACKBONE_DEPOSIT_COUNT', 1000], ['SPINE_BACKBONE_DEPOSIT_CLINIC_MB', 10_485_760], ['SPINE_BACKBONE_DEPOSIT_DAYS', 365], ['SPINE_BACKBONE_DEPOSIT_UPLOADING', 20], ['SPINE_BACKBONE_DEPOSIT_UPLOADING_PERCENT', 100], ['SPINE_BACKBONE_DEPOSIT_EMPTY_MINUTES', 1440], ['SPINE_BACKBONE_CLINIC_MB', BACKBONE_CLINIC_MB_MAX], ['SPINE_BACKBONE_PAYING_CLINIC_MB', BACKBONE_CLINIC_MB_MAX]] as const) {
    const raw = env[name];
    if (raw !== undefined && raw.trim() !== '' && !(Number.isInteger(Number(raw)) && Number(raw) >= 1 && Number(raw) <= max)) problems.push(`${name} is "${raw}"; needs an integer 1-${max}`);
  }
  // What waits in a clinic's drop box is kept in the clinic's own room, and so is what is on its way to it (each bounded by the drop box's bound): the room must be
  // larger than twice that bound, or deposits could fill the whole of it (S-158).
  const roomMb = backboneClinicBytes(env) / MB, dropboxMb = backboneDepositLimits(env).clinicBytes / MB;
  if (roomMb <= 2 * dropboxMb) problems.push(`SPINE_BACKBONE_CLINIC_MB (${roomMb}) must be larger than twice SPINE_BACKBONE_DEPOSIT_CLINIC_MB (${dropboxMb}): deposits waiting and on their way would fill the clinic's whole room`);

  const store = readStoreConfig(env, problems);
  // The server calls no model (M-35): it checks the model settings as a device is given them (routes/relay.ts names the provider `relay`),
  // and leaves the provider's own (which one, its endpoint, region, project and key) to the relay, which checks them when it starts.
  const given = { ...env, SPINE_LLM_PROVIDER: 'relay', SPINE_EMBEDDINGS: /^(none)?$/i.test(env.SPINE_EMBEDDINGS ?? '') ? 'none' : 'relay' };
  const llm = readLlmConfig(given, problems);
  const { mail, registration, instance } = readMailConfig(env, problems);
  const parser = readParserConfig(env, problems);
  const embeddings = readEmbeddingConfig(given, problems);
  const billing = checkBillingSettings(env, instance, problems);

  if (problems.length > 0) throw new ConfigError(problems);

  return {
    // Binding loopback keeps trust boundary 2 intact: with trustProxy enabled,
    // a directly reachable Fastify means attacker-controlled X-Forwarded-*.
    host: env.SPINE_HOST ?? '127.0.0.1',
    port,
    sessionSecret,
    isProduction: env.NODE_ENV === 'production',
    store,
    llm,
    mail,
    parser,
    embeddings,
    registration,
    instance,
    billing,
  };
}

/**
 * A number setting, read alike everywhere: unset, blank, not a finite number or below `min` gives `fallback`, so a bad value never loosens a
 * limit; above `max` it is held to `max`. `fraction` says what a value with a fraction is: refused (the fallback, the default), rounded down
 * (`floor`, after the check against `min`) or kept as it is (`keep`).
 */
export function envNumber(raw: string | undefined, fallback: number, opts: { min?: number; max?: number; fraction?: 'refuse' | 'floor' | 'keep' } = {}): number {
  const { min = 1, max = Infinity, fraction = 'refuse' } = opts;
  if (raw === undefined || raw.trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min) return fallback;
  if (!Number.isInteger(n) && fraction === 'refuse') return fallback;
  return Math.min(fraction === 'floor' ? Math.floor(n) : n, max);
}

/** The most one file's current state may be, in kilobytes: a record's own limit. `SPINE_BACKBONE_STATE_KB` sets it below that, 2048 unless set. */
export const BACKBONE_STATE_KB_MAX = 20 * 1024;
const BACKBONE_STATE_KB = 2048;
export const backboneStateBytes = (env: NodeJS.ProcessEnv = process.env): number => envNumber(env.SPINE_BACKBONE_STATE_KB, BACKBONE_STATE_KB, { max: BACKBONE_STATE_KB_MAX }) * 1024;

const MB = 1024 * 1024;

/** How much one clinic on the backbone may keep while nobody pays for its app's clinics: `SPINE_BACKBONE_CLINIC_MB` megabytes, 51200 (50 GB) unless set. */
export const BACKBONE_CLINIC_MB_MAX = 104_857_600;
const BACKBONE_CLINIC_MB = 51_200;
export const backboneClinicBytes = (env: NodeJS.ProcessEnv = process.env): number => envNumber(env.SPINE_BACKBONE_CLINIC_MB, BACKBONE_CLINIC_MB, { max: BACKBONE_CLINIC_MB_MAX }) * MB;
/** How much one may keep once its app has set billing up, where each 100 GB is charged for: a bound against a runaway app, never below the other. `SPINE_BACKBONE_PAYING_CLINIC_MB`, 2097152 (2 TB) unless set. */
const BACKBONE_PAYING_CLINIC_MB = 2_097_152;
export const backbonePayingClinicBytes = (env: NodeJS.ProcessEnv = process.env): number =>
  Math.max(backboneClinicBytes(env), envNumber(env.SPINE_BACKBONE_PAYING_CLINIC_MB, BACKBONE_PAYING_CLINIC_MB, { max: BACKBONE_CLINIC_MB_MAX }) * MB);

/**
 * What patients may leave in a clinic's drop box for its review (docs/clinic-backbone.md, "Deposits from patients"): the bytes and the number of files one
 * drop-box session (opened by the app for one patient, for two hours) may have waiting or on their way, the bytes waiting in a clinic in all, how long a
 * deposit waits before it is removed unreviewed, and the most one file may be (the upload limit). Spine does not know who a patient is, so a bound for each
 * patient over time is the app's. The clinic pays for what waits, so each is bounded. `SPINE_BACKBONE_DEPOSIT_SESSION_MB` (2048),
 * `SPINE_BACKBONE_DEPOSIT_COUNT` (20), `SPINE_BACKBONE_DEPOSIT_CLINIC_MB` (10240) and `SPINE_BACKBONE_DEPOSIT_DAYS` (30).
 */
export interface DepositLimits {
  sessionBytes: number; sessionCount: number; clinicBytes: number; maxBytes: number; days: number;
  /** Uploads one session may have open at once, and the share (a fraction) of the clinic's bound that bytes still on their way count for. */
  sessionUploading: number; uploadingShare: number;
  /** How long an upload that has received no byte lives (one that has received some lives the day). */
  emptyMs: number;
}
export const DEPOSIT_MAX_BYTES = 2 * 1024 * 1024 * 1024;
export const backboneDepositLimits = (env: NodeJS.ProcessEnv = process.env): DepositLimits => ({
  sessionBytes: envNumber(env.SPINE_BACKBONE_DEPOSIT_SESSION_MB, 2048, { max: 1_048_576 }) * 1024 * 1024,
  sessionCount: envNumber(env.SPINE_BACKBONE_DEPOSIT_COUNT, 20, { max: 1000 }),
  clinicBytes: envNumber(env.SPINE_BACKBONE_DEPOSIT_CLINIC_MB, 10_240, { max: 10_485_760 }) * 1024 * 1024,
  maxBytes: DEPOSIT_MAX_BYTES,
  days: envNumber(env.SPINE_BACKBONE_DEPOSIT_DAYS, 30, { max: 365 }),
  sessionUploading: envNumber(env.SPINE_BACKBONE_DEPOSIT_UPLOADING, 2, { max: 20 }),
  uploadingShare: envNumber(env.SPINE_BACKBONE_DEPOSIT_UPLOADING_PERCENT, 25, { max: 100 }) / 100,
  emptyMs: envNumber(env.SPINE_BACKBONE_DEPOSIT_EMPTY_MINUTES, 60, { max: 1440 }) * 60_000,
});

/**
 * What a clinic's app may send to one patient's inbox: how many deliveries and bytes may wait for the patient's device to take them in, in one inbox
 * and in all of the account's, and how many an hour. For the first hours of an inbox (`SPINE_INBOX_HISTORY_HOURS`, 24; 0 turns it off), when a cabinet
 * sends a patient who has just connected the whole of their history, the limits are the larger ones; then the usual. The window is the inbox's own
 * age, which the patient's consent made (allowing the app again makes a new inbox), so no app can ask for it. The bytes wait in the database
 * (`clinic_deliveries`), so the larger limits are a size the database must bear: `SPINE_INBOX_HISTORY_MB` and `SPINE_INBOX_HISTORY_ACCOUNT_MB`.
 */
export interface InboxLimits { waiting: number; bytes: number; accountBytes: number; perHour: number }
/**
 * When an inbox's window for the larger limits ends: the first hours of its life, or the end of a window its patient opened under Account (`history_until`), whichever is later.
 * Nothing in a request sets it, so no app can ask for one; with `SPINE_INBOX_HISTORY_HOURS=0` there is none.
 */
export const historyEnds = (inbox: { created_at: string; history_until?: string | null }, historyMs: number): number =>
  historyMs > 0 ? Math.max(Date.parse(inbox.created_at) + historyMs, inbox.history_until ? Date.parse(inbox.history_until) : 0) : 0;
export function inboxLimits(env: NodeJS.ProcessEnv = process.env): { normal: InboxLimits; history: InboxLimits; historyMs: number; totalBytes: number; appBytes: number } {
  const mb = (raw: string | undefined, fallback: number) => envNumber(raw, fallback) * 1_000_000;
  return {
    normal: { waiting: 30, bytes: 80_000_000, accountBytes: 120_000_000, perHour: 60 },
    history: {
      waiting: envNumber(env.SPINE_INBOX_HISTORY_WAITING, 500),
      bytes: mb(env.SPINE_INBOX_HISTORY_MB, 400),
      accountBytes: mb(env.SPINE_INBOX_HISTORY_ACCOUNT_MB, 800),
      perHour: envNumber(env.SPINE_INBOX_HISTORY_PER_HOUR, 2000),
    },
    historyMs: envNumber(env.SPINE_INBOX_HISTORY_HOURS, 24, { min: 0 }) * 3_600_000,
    // What may wait in every inbox of every account at once, and in the inboxes of one app: the bodies are kept in the database, which is small and is backed up daily.
    totalBytes: mb(env.SPINE_INBOX_WAITING_TOTAL_MB, 2048),
    appBytes: mb(env.SPINE_INBOX_APP_WAITING_MB, 1024),
  };
}

/**
 * A large file in a visit (docs/integrations.md, "A large file in a visit"): the most one study may be (its sealed bytes: 2 GiB of content and the
 * sealing's few megabytes by default; the device sets no size of its own, so this is the bound on a single study), how many may wait in one inbox, how many bytes in all of an account's inboxes, and how many days the patient's device has to
 * take one in after the clinic finished it. The bytes are kept in the object store, not the database.
 */
export function studyLimits(env: NodeJS.ProcessEnv = process.env): { sealedBytes: number; perInbox: number; accountBytes: number; appBytes: number; readyMs: number } {
  return {
    sealedBytes: envNumber(env.SPINE_INBOX_STUDY_MB, 2056) * 1024 * 1024,
    perInbox: envNumber(env.SPINE_INBOX_STUDIES, 5),
    accountBytes: envNumber(env.SPINE_INBOX_STUDY_ACCOUNT_MB, 8192) * 1024 * 1024,
    // All the studies of one app waiting for patients at once: one app cannot fill the object store, whatever the number of its patients.
    appBytes: envNumber(env.SPINE_INBOX_STUDY_APP_MB, 20480) * 1024 * 1024,
    readyMs: envNumber(env.SPINE_INBOX_STUDY_DAYS, 30) * 86_400_000,
  };
}

/** Any number above nothing: the `min` of a setting that may be a fraction but must be more than zero. */
const ABOVE_ZERO = Number.MIN_VALUE;

/** The ceilings on account mail and sign-ups an hour for the whole instance (S-51), and the month's AI cost past which sign-ups wait (`SPINE_AI_CEILING_EUR`; 0, unset, none). */
export function signupLimits(env: NodeJS.ProcessEnv = process.env): { mailPerHour: number; signupsPerHour: number; aiCeilingEur: number } {
  return {
    mailPerHour: envNumber(env.SPINE_MAIL_MAX_PER_HOUR, 120),
    signupsPerHour: envNumber(env.SPINE_SIGNUPS_MAX_PER_HOUR, 60),
    aiCeilingEur: envNumber(env.SPINE_AI_CEILING_EUR, 0, { min: ABOVE_ZERO, fraction: 'keep' }),
  };
}

/** The launch list (`routes/waitlist.ts`): whether the sign-in page offers it (`SPINE_WAITLIST=on`) and how many addresses it holds at most (`SPINE_WAITLIST_MAX`, 20,000). */
export function waitlistSettings(env: NodeJS.ProcessEnv = process.env): { on: boolean; max: number } {
  return { on: (env.SPINE_WAITLIST ?? 'off') === 'on', max: envNumber(env.SPINE_WAITLIST_MAX, 20_000) };
}

/** The operator's contact, which every mail and the pages name (`SPINE_OPERATOR_CONTACT`); null where there is none. */
export const operatorContactSetting = (env: NodeJS.ProcessEnv = process.env): string | null => env.SPINE_OPERATOR_CONTACT?.trim() || null;

/** The two settings security.txt is written from, raw: the contact for vulnerabilities (`SPINE_OPERATOR_SECURITY_CONTACT`) and the operator's own. */
export const securityContactSettings = (env: NodeJS.ProcessEnv = process.env): { security?: string; operator?: string } => ({ security: env.SPINE_OPERATOR_SECURITY_CONTACT, operator: env.SPINE_OPERATOR_CONTACT });

/** The address that also gets every alert, whatever the jobs say (`SPINE_ALERT_EMAIL`), lower-cased; undefined where there is none. */
export const alertEmail = (env: NodeJS.ProcessEnv = process.env): string | undefined => env.SPINE_ALERT_EMAIL?.trim().toLowerCase() || undefined;

/** Where a shared link's footer leads (`SPINE_LANDING_URL`), raw: the recipient's core reads it as `landingUrl` does; empty where the operator named none. */
export const landingSetting = (env: NodeJS.ProcessEnv = process.env): string => (env.SPINE_LANDING_URL ?? '').trim();

/** The name an authenticator app shows for the account: the instance's domain, or "Archive" with none. */
export const totpIssuer = (env: NodeJS.ProcessEnv = process.env): string => env.SPINE_DOMAIN || 'Archive';

/** The relay's public keys a receipt may be signed with (`SPINE_RECEIPT_KEYS`), raw. */
export const receiptKeysSetting = (env: NodeJS.ProcessEnv = process.env): string | undefined => env.SPINE_RECEIPT_KEYS;

/**
 * The server's secret (`SESSION_SECRET`), which signs the session cookie and which every key and signed token below is made from. `loadConfig`
 * refuses to start without it; the hourly job and the CLI never run that, so this refuses too, rather than sign a link with an empty key anyone
 * could make.
 */
function serverSecret(env: NodeJS.ProcessEnv): string {
  const secret = env.SESSION_SECRET;
  if (!secret) throw new Error('SESSION_SECRET is not set');
  return secret;
}

/**
 * An HMAC-SHA256 under the server's secret of the parts joined by NUL. A signed token's first part names what it is for (`unsubscribe`,
 * `invite`, `email-2fa`), so one made for one purpose is never good for another. Each purpose keeps the message it was made with when it had its
 * own copy of this, so the links and codes already out stay good.
 */
export function serverMac(parts: string[], env: NodeJS.ProcessEnv = process.env): Buffer {
  return createHmac('sha256', serverSecret(env)).update(parts.join('\0'), 'utf8').digest();
}

/** The keys made from the server's secret: the one TOTP secrets are sealed under (S-21) and the one that signs the links to an invoice's PDF. */
export type ServerKeyPurpose = 'totp' | 'invoice-pdf-links';

/** A key made from the server's secret for one purpose; each is made as it was before there was one place for them, so nothing sealed or signed with one changes. */
export function serverKey(purpose: ServerKeyPurpose, env: NodeJS.ProcessEnv = process.env): Buffer {
  switch (purpose) {
    case 'totp':
      return Buffer.from(hkdfSync('sha256', serverSecret(env), 'spine', 'spine totp secret v1', 32));
    case 'invoice-pdf-links':
      return serverMac(['spine-invoice-pdf-links'], env);
  }
}

/**
 * A token that carries an account's id and a signature only this server can make, for one purpose: `make(id)` is `id.mac`, the first `hexLength`
 * hex digits of `serverMac([purpose, id])`; `read(token)` is the id where the signature is right, else null (and for anything longer than
 * `maxLength`). The unsubscribe link and the invitation link are made with it.
 */
export function signedId(purpose: string, hexLength: number, maxLength: number): { make: (id: string) => string; read: (token: unknown) => string | null } {
  const mac = (id: string) => serverMac([purpose, id]).toString('hex').slice(0, hexLength);
  return {
    make: id => `${id}.${mac(id)}`,
    read: token => {
      if (typeof token !== 'string' || token.length > maxLength) return null;
      const dot = token.lastIndexOf('.');
      if (dot < 1) return null;
      const id = token.slice(0, dot);
      const given = Buffer.from(token.slice(dot + 1), 'utf8');
      const expected = Buffer.from(mac(id), 'utf8');
      return given.length === expected.length && timingSafeEqual(given, expected) ? id : null;
    },
  };
}

export interface SessionLimits {
  /** A sign-in unused for this long ends (`SPINE_SESSION_IDLE_HOURS`, default 24). */
  idleMs: number;
  /** A sign-in ends this long after it began, however much it is used (`SPINE_SESSION_DAYS`, default 14). */
  absoluteMs: number;
}

/** How long a sign-in lasts (SECURITY.md S-33). A bad value falls back to the default rather than lengthening a session. */
export function sessionLimits(env: NodeJS.ProcessEnv = process.env): SessionLimits {
  return {
    idleMs: envNumber(env.SPINE_SESSION_IDLE_HOURS, 24, { min: ABOVE_ZERO, max: 24 * 30, fraction: 'keep' }) * 60 * 60 * 1000,
    absoluteMs: envNumber(env.SPINE_SESSION_DAYS, 14, { min: ABOVE_ZERO, max: 90, fraction: 'keep' }) * 24 * 60 * 60 * 1000,
  };
}

/**
 * What one account may keep in its vault (ciphertext, so a count of bytes and nothing else): `SPINE_VAULT_MAX_MB` for the whole
 * account (default 5120) `SPINE_VAULT_MAX_OBJECT_MB` for one object (default 100) and `SPINE_VAULT_MAX_OBJECTS` for how many an account holds (default 50,000; the quota counts bytes, so without it a million one-byte objects fit). A bad value gives the default.
 */
export function vaultLimits(env: NodeJS.ProcessEnv = process.env): { accountBytes: number; objectBytes: number; objects: number } {
  const mb = (raw: string | undefined, fallback: number) => envNumber(raw, fallback, { fraction: 'floor' }) * 1024 * 1024;
  return { accountBytes: mb(env.SPINE_VAULT_MAX_MB, 5120), objectBytes: mb(env.SPINE_VAULT_MAX_OBJECT_MB, 100), objects: envNumber(env.SPINE_VAULT_MAX_OBJECTS, 50_000) };
}

/**
 * What one account may publish as sealed shares (docs/crypto-design.md, stage 4): bytes only, since the server cannot see what is in
 * them. `SPINE_SHARE_MAX_MB` for one sealed database or page image (default 100), `SPINE_SHARE_MAX_TOTAL_MB` for all of an account's
 * live shares together (default 1024), `SPINE_SHARE_MAX_LIVE` for how many are live at once (default 50). A bad value gives the default.
 */
/**
 * Whether a visitor may upload their own files in the demo (SECURITY.md M-39), and how many: `SPINE_DEMO_UPLOADS=on` (default off: each
 * visitor costs model calls the operator pays for), `SPINE_DEMO_MAX_UPLOADS` files (default 3), the first `SPINE_DEMO_MAX_PAGES` pages of
 * each (default 5). A bad number gives the default. These are what the demo's core is told; the relay's count is what bounds the calls.
 */
export function demoUploads(env: NodeJS.ProcessEnv = process.env): { uploads: number; pages: number } | null {
  if ((env.SPINE_DEMO_UPLOADS ?? '').trim().toLowerCase() !== 'on') return null;
  return { uploads: envNumber(env.SPINE_DEMO_MAX_UPLOADS, 3), pages: envNumber(env.SPINE_DEMO_MAX_PAGES, 5) };
}

export function sharedLimits(env: NodeJS.ProcessEnv = process.env): { partBytes: number; totalBytes: number; live: number } {
  const n = (raw: string | undefined, fallback: number) => envNumber(raw, fallback, { fraction: 'floor' });
  return { partBytes: n(env.SPINE_SHARE_MAX_MB, 100) * 1024 * 1024, totalBytes: n(env.SPINE_SHARE_MAX_TOTAL_MB, 1024) * 1024 * 1024, live: n(env.SPINE_SHARE_MAX_LIVE, 50) };
}
