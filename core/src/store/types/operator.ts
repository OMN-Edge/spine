/** The store interface, part of `../types.ts`: the operator's jobs and log, and the support desk. */

/** How far a person may go in a job: not at all, read, or read and change. */
export type JobLevel = 'off' | 'look' | 'change';

export type NoticeMode = 'each' | 'hourly' | 'morning';

/** One person's jobs on the operator's side, and their notice hours (`server/src/staff/`). The administrator is named in the settings, not here. */
export interface StaffRecord {
  user_id: string;
  support: boolean;
  billing: JobLevel;
  marketing: JobLevel;
  given_by: string | null;
  given_at: string;
  /** Seven characters, Monday first, `1` for a day the person answers. */
  notice_days: string;
  /** Minutes after midnight in the person's own time zone. */
  notice_from: number;
  notice_to: number;
  notice_mode: NoticeMode;
  /** The languages this person reads, besides the one their screens are in, comma separated: a support message in one of them is not translated for them. */
  read_languages: string;
  /** The person's local day the morning mail was claimed for, and when the last daytime mail was. */
  morning_on: string | null;
  last_notice_at: string | null;
}

/** A line of the operator's log: who did what to whom, when. Never what a request said. */
export interface OperatorLogRecord {
  id: number;
  at: string;
  /** Who did it (an administrator, or the person themselves); null for the service. */
  actor_id: string | null;
  subject_id: string | null;
  kind: string;
  /** A small JSON object of times and names of jobs; never a word of a request. */
  detail: string | null;
}

/** The desk's key pair: the public half, and who made it. Its private half is with each holder, sealed. */
export interface SupportKeyRecord { id: string; public_key: string; made_by: string; made_at: string; retired_at: string | null }

/**
 * A person who answers and the support key, as they hold it: `sealed` under their own account key once they have opened it, or `boxed` from the one who
 * gave it until then (an authenticated box from the giver's key pair to theirs).
 */
export interface SupportHolderRecord { key_id: string; user_id: string; sealed: string | null; boxed: string | null; given_by: string | null; given_at: string }

export interface StaffRepository {
  get(userId: string): Promise<StaffRecord | null>;
  list(): Promise<StaffRecord[]>;
  /** Gives or changes a person's jobs, keeping their notice hours. */
  put(userId: string, jobs: { support: boolean; billing: JobLevel; marketing: JobLevel }, by: string, at: string): Promise<void>;
  remove(userId: string): Promise<void>;
  /** A person's notice hours; makes a row with no job for one who has none (the administrator). */
  setNotices(userId: string, n: { days: string; from: number; to: number; mode: NoticeMode; languages?: string }, at: string): Promise<void>;
  /** True once for a person and a local day: the morning mail is theirs to send. */
  claimMorning(userId: string, day: string): Promise<boolean>;
  /** True if no daytime mail was sent to the person since `notBefore`, and then `at` is the last one. */
  claimNotice(userId: string, at: string, notBefore: string): Promise<boolean>;
  log(entry: Omit<OperatorLogRecord, 'id'>): Promise<void>;
  logPage(limit: number, offset?: number): Promise<OperatorLogRecord[]>;
  logCount(): Promise<number>;
  pruneLog(before: string): Promise<number>;
  /** The support key new requests are sealed to, if one has been made. */
  supportKey(): Promise<SupportKeyRecord | null>;
  supportKeys(): Promise<SupportKeyRecord[]>;
  /** Makes the first key, or a new one in place of the current, which is retired (still held, for the requests sealed to it). False if `replacing` is not the current one. */
  makeSupportKey(key: Omit<SupportKeyRecord, 'retired_at'>, replacing: string | null): Promise<boolean>;
  holders(keyId: string): Promise<SupportHolderRecord[]>;
  heldBy(userId: string): Promise<SupportHolderRecord[]>;
  putHolder(h: SupportHolderRecord): Promise<void>;
  removeHolder(userId: string): Promise<void>;
}

export type SupportState = 'waiting' | 'answered' | 'closed';

export type SupportAuthor = 'person' | 'support';

export type SupportKind = 'text' | 'records_ask' | 'records_grant' | 'records_stop' | 'records_open';

/** One request for help, as the server keeps it: who, which key, the times and its state; everything said in it is sealed (`web/src/crypto/support.ts`). */
export interface SupportRequestRecord {
  id: string;
  user_id: string;
  key_id: string;
  /** The request's key sealed under the person's account key, and wrapped to the support key. */
  wrapped_user: string;
  wrapped_support: string;
  /** What came with it (the page, the device, the help texts shown), sealed under the request's key. */
  context: string;
  state: SupportState;
  opened_at: string;
  last_at: string;
  last_from: SupportAuthor;
  answered_by: string | null;
  closed_at: string | null;
  closed_by: string | null;
  person_seen_at: string | null;
  /** Records opened to the one who asked (T-174): a small JSON of who, the share's id and until when; null when there is none. */
  access: string | null;
}

export interface SupportMessageRecord {
  request_id: string;
  user_id: string;
  seq: number;
  author: SupportAuthor;
  /** Who of the people who answer wrote it; null for the person. */
  author_id: string | null;
  kind: SupportKind;
  body: string;
  at: string;
}

export interface SupportRepository {
  /** Opens a request with its first message; refused while the account has one that is not closed. */
  open(userId: string, request: Omit<SupportRequestRecord, 'user_id' | 'state' | 'last_at' | 'last_from' | 'answered_by' | 'closed_at' | 'closed_by' | 'person_seen_at' | 'access'>, body: string): Promise<'ok' | 'open_exists'>;
  ofUser(userId: string): Promise<SupportRequestRecord[]>;
  get(userId: string, id: string): Promise<SupportRequestRecord | null>;
  messages(userId: string, id: string): Promise<SupportMessageRecord[]>;
  /** The person writes: the request waits for an answer again, a closed one opens. Null if there is no such request, or for letting someone read the records in a closed one. */
  addFromPerson(userId: string, id: string, kind: SupportKind, body: string, at: string): Promise<number | null>;
  seen(userId: string, id: string, at: string): Promise<void>;
  /** Removes a request, its messages and its keys; what it was, or null. */
  remove(userId: string, id: string): Promise<SupportRequestRecord | null>;
  /** Records the share opened to the one who answers, in place of any before it (`before`, for the caller to end). Null if there is no such request or it is closed. */
  openAccess(userId: string, id: string, access: string): Promise<{ before: string | null } | null>;
  /** Forgets that share once it is ended, unless another took its place. */
  clearAccess(userId: string, id: string, access: string): Promise<void>;
  /** The operator's side: every request with records opened to someone who answers. */
  withAccess(): Promise<SupportRequestRecord[]>;
  /** The desk: one request, any account's. */
  request(id: string): Promise<SupportRequestRecord | null>;
  /** The desk: requests by state, the oldest waiting first, the latest answered first. */
  deskList(state: SupportState, limit: number, offset?: number): Promise<SupportRequestRecord[]>;
  /** The desk: every request of one account, oldest first, with its messages. */
  deskOf(userId: string): Promise<Array<SupportRequestRecord & { messages: SupportMessageRecord[] }>>;
  /** Someone who answers writes; the request is answered (or stays as it is for a message of another kind). */
  addFromSupport(id: string, authorId: string, kind: SupportKind, body: string, at: string): Promise<number | null>;
  close(id: string, by: string, at: string): Promise<boolean>;
  reopen(id: string, at: string): Promise<boolean>;
  counts(): Promise<{ waiting: number; answered: number; oldest_waiting_at: string | null }>;
  /** Removes the requests closed before `before`; how many. */
  prune(before: string): Promise<number>;
}
