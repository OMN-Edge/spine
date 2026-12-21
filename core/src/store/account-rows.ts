import type {
  DelegationRecord, EfacturaDocument, InvoiceIndex, JobLevel, NoticeMode, OperatorLogRecord, PasskeyRecord, QueuedInvoice, SharedBundle, SharedOpen, SharedRequest,
  PlanState, StaffRecord, SubscriptionRecord, SupportMessageRecord, VaultKeysRecord, VaultObjectMeta, WithdrawalRecord,
} from './types.js';

/**
 * What both adapters of the accounts read the same way: the columns a statement lists and the row it turns into a record. SQLite hands back
 * numbers and Postgres a 64-bit integer as a number or text, so every number goes through `Number()` and every 0/1 is compared, whichever
 * engine read it. A column list or a mapper written once here cannot drift between the two (as `account-tables.ts` is for what a user owns).
 */
type Row = Record<string, unknown>;

const text = (v: unknown): string => v as string;
const textOrNull = (v: unknown): string | null => (v as string | null | undefined) ?? null;
const numberOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

/** Every column of `users`, named so a column added later is a decision, not something `SELECT *` hands out. */
export const USER_COLUMNS = 'id, email, password_hash, auth_version, email_verified_at, approved, email_recovery, email_second_factor, language, time_zone, display_name, created_at, approved_at, health_consent_at, health_consent_version, terms_accepted_at, terms_version';

export const PASSKEY_COLUMNS = 'id, user_id, public_key, counter, transports, name, backed_up, created_at, last_used_at, wrapped_key';

export const asPasskey = (r: Row): PasskeyRecord => ({
  id: text(r.id), user_id: text(r.user_id), public_key: text(r.public_key), counter: Number(r.counter),
  transports: r.transports ? (JSON.parse(r.transports as string) as string[]) : null, name: text(r.name),
  backed_up: Number(r.backed_up) === 1, created_at: text(r.created_at), last_used_at: textOrNull(r.last_used_at),
  wrapped_key: textOrNull(r.wrapped_key),
});

export const SESSION_COLUMNS = 'id, created_at, last_seen_at, user_agent, address';

export const ENROLMENT_COLUMNS = 'id, state, expires_at, requested_at, requester_agent, requester_country';

// Sealed shares and emergency cards.

/** Openings kept for a share until its owner's device collects them: past this a request is not written down, so the record cannot be filled (S-54). */
export const MAX_PENDING_OPENS = 1000;

/** Live emergency cards an account may have: one for each person it keeps records for. */
export const MAX_CARDS = 10;

export const BUNDLE_COLUMNS = 'id, user_id, created_at, expires_at, require_approval, size, blobs, blob_bytes, revoked_at, kind, pass_check, profile_id, opens_at';
export const SHARE_REQUEST_COLUMNS = 'id, bundle_id, visitor_key, status, wrapped_key, note, country, requested_at, decided_at';
export const OPEN_COLUMNS = 'id, bundle_id, at, country, document_id, count_view';

export const bundleOf = (r: Row): SharedBundle => ({
  id: text(r.id),
  userId: text(r.user_id),
  createdAt: text(r.created_at),
  expiresAt: text(r.expires_at),
  requireApproval: Number(r.require_approval) === 1,
  size: Number(r.size),
  blobs: Number(r.blobs),
  blobBytes: Number(r.blob_bytes),
  revokedAt: textOrNull(r.revoked_at),
  passCheck: textOrNull(r.pass_check),
  kind: r.kind === 'card' ? 'card' : 'share',
  profileId: textOrNull(r.profile_id),
  opensAt: textOrNull(r.opens_at),
});

export const requestOf = (r: Row): SharedRequest => ({
  id: text(r.id),
  bundleId: text(r.bundle_id),
  visitorKey: text(r.visitor_key),
  status: r.status as SharedRequest['status'],
  wrappedKey: textOrNull(r.wrapped_key),
  note: textOrNull(r.note),
  country: textOrNull(r.country),
  requestedAt: text(r.requested_at),
  decidedAt: textOrNull(r.decided_at),
});

export const openOf = (r: Row): SharedOpen => ({
  id: Number(r.id), bundleId: text(r.bundle_id), at: text(r.at), country: textOrNull(r.country), documentId: textOrNull(r.document_id), countView: Number(r.count_view) === 1,
});

// Support and the operator's jobs.

export const SUPPORT_REQUEST_COLUMNS = 'id, user_id, key_id, wrapped_user, wrapped_support, context, state, opened_at, last_at, last_from, answered_by, closed_at, closed_by, person_seen_at, access';
export const SUPPORT_MESSAGE_COLUMNS = 'request_id, user_id, seq, author, author_id, kind, body, at';

export const asSupportMessage = (r: SupportMessageRecord): SupportMessageRecord => ({ ...r, seq: Number(r.seq) });

export const STAFF_COLUMNS = 'user_id, support, billing, marketing, given_by, given_at, notice_days, notice_from, notice_to, notice_mode, read_languages, morning_on, last_notice_at';
export const LOG_COLUMNS = 'id, at, actor_id, subject_id, kind, detail';
export const SUPPORT_KEY_COLUMNS = 'id, public_key, made_by, made_at, retired_at';
export const HOLDER_COLUMNS = 'key_id, user_id, sealed, boxed, given_by, given_at';

export const asStaff = (r: Row): StaffRecord => ({
  user_id: text(r.user_id), support: Number(r.support) === 1, billing: r.billing as JobLevel, marketing: r.marketing as JobLevel,
  given_by: textOrNull(r.given_by), given_at: text(r.given_at),
  notice_days: text(r.notice_days), notice_from: Number(r.notice_from), notice_to: Number(r.notice_to), notice_mode: r.notice_mode as NoticeMode,
  read_languages: text(r.read_languages), morning_on: textOrNull(r.morning_on), last_notice_at: textOrNull(r.last_notice_at),
});

export const asLogEntry = (r: OperatorLogRecord): OperatorLogRecord => ({ ...r, id: Number(r.id) });

// The vault.

export const VAULT_OBJECT_COLUMNS = 'id, profile_id, kind, seq, size, wrapped_key, deleted, created_at, updated_at, digest';
export const VAULT_KEY_COLUMNS = 'user_id, kdf_salt, kdf_params, wrapped_by_master, wrapped_by_recovery, public_key, wrapped_private_key, reset_verifier, seq, created_at, updated_at';

export const asVaultObject = (r: Row): VaultObjectMeta => ({
  id: text(r.id),
  profile_id: text(r.profile_id),
  kind: text(r.kind),
  seq: Number(r.seq),
  size: Number(r.size),
  wrapped_key: text(r.wrapped_key),
  deleted: Number(r.deleted) === 1,
  created_at: text(r.created_at),
  updated_at: text(r.updated_at),
  digest: r.digest == null ? '' : text(r.digest),
});

export const asVaultKeys = (r: Row): VaultKeysRecord => ({
  user_id: text(r.user_id), kdf_salt: text(r.kdf_salt), kdf_params: text(r.kdf_params), wrapped_by_master: text(r.wrapped_by_master),
  wrapped_by_recovery: text(r.wrapped_by_recovery), public_key: text(r.public_key), wrapped_private_key: text(r.wrapped_private_key),
  reset_verifier: textOrNull(r.reset_verifier), seq: Number(r.seq), created_at: text(r.created_at), updated_at: text(r.updated_at),
});

// Grants to another account.

export const GRANT_COLUMNS = 'id, owner_user_id, profile_id, delegate_user_id, role, wrapped_key, state, created_at, updated_at, delegate_hello, owner_blob, delegate_pin, owner_pin, note';

/** The grant's columns of a join, each named through `alias`. */
export const grantColumnsOf = (alias: string): string => GRANT_COLUMNS.split(', ').map(c => `${alias}.${c}`).join(', ');

export const asGrant = (r: Row): DelegationRecord => ({
  id: text(r.id), owner_user_id: text(r.owner_user_id), profile_id: text(r.profile_id), delegate_user_id: text(r.delegate_user_id),
  role: r.role as DelegationRecord['role'], wrapped_key: textOrNull(r.wrapped_key), state: r.state as DelegationRecord['state'],
  created_at: text(r.created_at), updated_at: text(r.updated_at),
  delegate_hello: textOrNull(r.delegate_hello), owner_blob: textOrNull(r.owner_blob),
  delegate_pin: textOrNull(r.delegate_pin), owner_pin: textOrNull(r.owner_pin),
  note: textOrNull(r.note),
});

// Billing.

export const SUBSCRIPTION_COLUMNS = 'user_id, provider, customer_id, subscription_id, billing_interval, plan, status, founding, current_period_end, cancel_scheduled, updated_at, started_at';

export const asSubscription = (r: Row): SubscriptionRecord => ({
  user_id: text(r.user_id),
  provider: r.provider as SubscriptionRecord['provider'],
  customer_id: textOrNull(r.customer_id),
  subscription_id: textOrNull(r.subscription_id),
  interval: (r.billing_interval as SubscriptionRecord['interval']) ?? null,
  plan: r.plan === 'family' ? 'family' : r.plan === 'essential' ? 'essential' : 'premium',
  status: text(r.status),
  founding: Number(r.founding) === 1,
  current_period_end: textOrNull(r.current_period_end),
  cancel_scheduled: Number(r.cancel_scheduled) === 1,
  updated_at: text(r.updated_at),
  started_at: textOrNull(r.started_at),
});

/** Spine's copy of an account's plan (`types/plans.ts`): the columns a statement reads, and the order `put` and `fill` write them in after the account. */
export const PLAN_STATE_COLUMNS = 'user_id, plan, status, billing_interval, founding, current_period_end, cancel_scheduled, started_at, kind, biller, awaiting, updated_at';

export const asPlanState = (r: Row): PlanState => ({
  user_id: text(r.user_id),
  plan: r.plan === 'family' ? 'family' : r.plan === 'essential' ? 'essential' : 'premium',
  status: text(r.status),
  interval: (r.billing_interval as PlanState['interval']) ?? null,
  founding: Number(r.founding) === 1,
  current_period_end: textOrNull(r.current_period_end),
  cancel_scheduled: Number(r.cancel_scheduled) === 1,
  started_at: textOrNull(r.started_at),
  kind: r.kind === 'granted' ? 'granted' : 'paid',
  biller: textOrNull(r.biller),
  awaiting: Number(r.awaiting) === 1,
  updated_at: text(r.updated_at),
});

/** The values `put` and `fill` write, after the account and before the time, in the order of `PLAN_STATE_COLUMNS`. */
export const planStateValues = (s: Omit<PlanState, 'user_id' | 'updated_at'>): unknown[] =>
  [s.plan, s.status, s.interval, s.founding ? 1 : 0, s.current_period_end, s.cancel_scheduled ? 1 : 0, s.started_at, s.kind, s.biller, s.awaiting ? 1 : 0];

/** The fields of a queued invoice and of an e-Factura document a patch may set: the statements are built from what a patch names, never from its keys. */
export const INVOICE_FIELDS = ['state', 'attempts', 'next_attempt_at', 'last_error', 'issuer_ref', 'series', 'number', 'resume', 'eu_minor', 'refund_minor', 'issuer'];
export const EFACTURA_FIELDS = ['xml', 'input', 'anaf_index', 'anaf_state', 'anaf_message', 'signed'];

export const INVOICE_COLUMNS = 'ref, user_id, state, attempts, next_attempt_at, last_error, issuer_ref, series, number, resume, eu_minor, refund_minor, issuer, created_at, updated_at';
export const WITHDRAWAL_COLUMNS = 'id, user_id, state, requested_at, decided_at, refunded_minor, note, subscription_id';
export const EFACTURA_COLUMNS = 'draft_id, kind, series, number, issue_date, reverses, xml, input, anaf_index, anaf_state, anaf_message, signed, created_at, updated_at';

export const asInvoice = (r: Row): QueuedInvoice => ({
  ref: text(r.ref), user_id: textOrNull(r.user_id), state: r.state as QueuedInvoice['state'], attempts: Number(r.attempts), next_attempt_at: text(r.next_attempt_at),
  last_error: textOrNull(r.last_error), issuer_ref: textOrNull(r.issuer_ref), series: textOrNull(r.series), number: textOrNull(r.number),
  resume: (r.resume as QueuedInvoice['resume']) ?? null, eu_minor: numberOrNull(r.eu_minor), refund_minor: numberOrNull(r.refund_minor),
  issuer: textOrNull(r.issuer),
  created_at: text(r.created_at), updated_at: text(r.updated_at),
});

export const asWithdrawal = (r: Row): WithdrawalRecord => ({
  id: text(r.id), user_id: text(r.user_id), state: r.state as WithdrawalRecord['state'], requested_at: text(r.requested_at), decided_at: textOrNull(r.decided_at),
  refunded_minor: numberOrNull(r.refunded_minor), note: textOrNull(r.note), subscription_id: textOrNull(r.subscription_id),
});

export const asEfacturaDocument = (r: Row): EfacturaDocument => ({
  draft_id: text(r.draft_id), kind: r.kind as EfacturaDocument['kind'], series: text(r.series), number: Number(r.number), issue_date: text(r.issue_date),
  reverses: textOrNull(r.reverses), xml: textOrNull(r.xml), input: textOrNull(r.input), anaf_index: textOrNull(r.anaf_index),
  anaf_state: (r.anaf_state as EfacturaDocument['anaf_state']) ?? null, anaf_message: textOrNull(r.anaf_message), signed: textOrNull(r.signed),
  created_at: text(r.created_at), updated_at: text(r.updated_at),
});

/** The rows of the invoice index, as both adapters select them (the statements name the same columns). */
export const asInvoiceIndex = (documents: Row[], queued: Row[]): InvoiceIndex => ({
  documents: documents.map(d => ({
    draft_id: text(d.draft_id), kind: d.kind as EfacturaDocument['kind'], series: text(d.series), number: Number(d.number), issue_date: text(d.issue_date),
    anaf_state: (d.anaf_state as EfacturaDocument['anaf_state']) ?? null, anaf_message: textOrNull(d.anaf_message),
    buyer: textOrNull(d.buyer), reverses_number: textOrNull(d.reverses_number),
  })),
  queued: queued.map(q => ({
    ref: text(q.ref), issuer_ref: textOrNull(q.issuer_ref), series: textOrNull(q.series), number: text(q.number), created_at: text(q.created_at),
    issue_date: textOrNull(q.issue_date), buyer: textOrNull(q.buyer), reverses_number: textOrNull(q.reverses_number),
  })),
});
