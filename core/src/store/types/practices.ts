/**
 * Doctors on Spine (docs/doctors.md, SECURITY.md **M-60**): a practice an account opens beside its own records, the patients who connect
 * with it, what each lets it see and the conversation between them.
 *
 * What the server holds here is the doctor's public profile (it is meant to be read by anyone with its address), who is connected with
 * whom and when, the share keys sealed to a doctor's account key, and sealed messages. It never holds a word of a message or a key it
 * could open: a share's key is in a box only the doctor's private key opens, and a message is in a box only the two accounts open.
 */

/** Where a practice is: being written (`draft`), waiting for a person to look at its register entry (`review`), open, or declined. */
export type PracticeState = 'draft' | 'review' | 'open' | 'declined';

/** The register a doctor is in: the dentists' (CMSR), the physicians' (CMR), or another country's. */
export type PracticeRegister = 'cmsr' | 'cmr' | 'other';

/** What a doctor writes of themselves; every field but the register is optional. Lists are kept as JSON. */
export interface PracticeFields {
  title: string;
  name: string;
  practises: string;
  about: string;
  languages: string[];
  hours: string;
  places: string[];
  /** A small picture as a `data:` address (checked by the route), or null. */
  photo: string | null;
}

export interface PracticeRecord extends PracticeFields {
  user_id: string;
  /** The random part of the profile's address, `/dr/<slug>`. */
  slug: string;
  state: PracticeState;
  register_body: PracticeRegister | null;
  register_number: string | null;
  /** The address the doctor gave (a physician's QR code opens one), or null. */
  register_link: string | null;
  /** What the dentists' register said of the number, as JSON, or null when it was not asked or did not answer. */
  register_found: string | null;
  register_at: string | null;
  /** Why a person declined it, in their words, shown to the doctor. */
  review_note: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  created_at: string;
  updated_at: string;
}

/** How a patient came to a practice: its code at the desk, its profile's address, a doctor's request after reading a link, or a clinic's software. */
export type PracticeVia = 'code' | 'profile' | 'link';

/** A patient (`user_id`) connected with a practice (`practice_user_id`). Ended by either side; only the patient opens it again. */
export interface PracticeLinkRecord {
  id: string;
  user_id: string;
  practice_user_id: string;
  state: 'open' | 'ended';
  via: PracticeVia;
  /** The doctor's public key, sealed under the patient's account key on their device: what the patient's devices trust, never the server's copy. */
  patient_pin: string | null;
  /** The patient's public key, sealed under the doctor's account key. */
  doctor_pin: string | null;
  created_at: string;
  ended_at: string | null;
  ended_by: string | null;
  last_at: string | null;
  last_from: string | null;
  patient_seen_at: string | null;
  doctor_seen_at: string | null;
}

/**
 * A doctor who opened a patient's link asks to connect (`practice_user_id` asks `user_id`, the link's owner). One ask for each link; the
 * doctor sees it waiting whatever the answer, so a "no" is never told.
 */
export interface PracticeAskRecord {
  id: string;
  user_id: string;
  practice_user_id: string;
  share_id: string;
  note: string;
  state: 'waiting' | 'yes' | 'no' | 'never';
  created_at: string;
  answered_at: string | null;
}

/** A share link addressed to a doctor: its key sealed to the doctor's account public key on the patient's device. */
export interface PracticeGrantRecord {
  share_id: string;
  user_id: string;
  practice_user_id: string;
  wrapped_key: string;
  ends_at: string;
  created_at: string;
}

/** A sealed message in a conversation; `user_id` is who wrote it. */
export interface PracticeMessageRecord {
  link_id: string;
  seq: number;
  user_id: string;
  body: string;
  created_at: string;
}

export interface PracticeRepository {
  // The doctor's own practice.
  mine(userId: string): Promise<PracticeRecord | null>;
  /** Makes the practice if there is none (a new slug, `draft`), then writes the fields. */
  save(userId: string, fields: PracticeFields, slug: string, now: string): Promise<PracticeRecord>;
  /** Records the register entry a doctor gave and what the lookup found, and moves the practice to `open` or `review`. */
  setRegister(userId: string, entry: { body: PracticeRegister; number: string; link: string | null; found: string | null }, state: 'open' | 'review', now: string): Promise<void>;

  // Anyone with the address (the profile is public by design).
  bySlug(slug: string): Promise<PracticeRecord | null>;
  /** The practices of these accounts, for the lists that name the other side. */
  ofUsers(userIds: string[]): Promise<PracticeRecord[]>;

  // The operator's side, after the job is checked (SECURITY.md **M-57**).
  waiting(): Promise<PracticeRecord[]>;
  decide(practiceUserId: string, state: 'open' | 'declined', note: string | null, reviewerId: string, now: string): Promise<boolean>;

  // Connections.
  /** Connects a patient with an open practice, or opens an ended connection again; an open one is returned as it is. */
  connect(userId: string, practiceUserId: string, via: PracticeVia, id: string, now: string): Promise<PracticeLinkRecord>;
  /** The connections a patient has, and the ones a practice has. */
  linksOf(userId: string): Promise<PracticeLinkRecord[]>;
  patientsOf(practiceUserId: string): Promise<PracticeLinkRecord[]>;
  /** One connection, if the account is either side of it. */
  link(userId: string, linkId: string): Promise<PracticeLinkRecord | null>;
  end(userId: string, linkId: string, now: string): Promise<boolean>;
  /** Keeps this side's sealed pin of the other's key. */
  pin(userId: string, linkId: string, pin: string): Promise<boolean>;
  seen(userId: string, linkId: string, now: string): Promise<void>;

  // A doctor's ask after reading a link.
  /** `asked` if this link was already asked from; `never` if the patient said not to be asked again (stored as asked, told as asked). */
  ask(practiceUserId: string, ownerId: string, shareId: string, note: string, id: string, now: string): Promise<'ok' | 'asked'>;
  asksTo(userId: string): Promise<PracticeAskRecord[]>;
  asksBy(practiceUserId: string): Promise<PracticeAskRecord[]>;
  answer(userId: string, askId: string, answer: 'yes' | 'no' | 'never', now: string): Promise<PracticeAskRecord | null>;

  // Shares addressed to a doctor.
  grant(userId: string, record: Omit<PracticeGrantRecord, 'user_id'>): Promise<boolean>;
  /** The live ones addressed to a practice: their share still exists and has not ended. */
  grantsTo(practiceUserId: string, now: string): Promise<PracticeGrantRecord[]>;
  grantsBy(userId: string, now: string): Promise<PracticeGrantRecord[]>;
  dropGrant(userId: string, shareId: string): Promise<void>;

  // Conversations.
  /** Adds a sealed message to an open connection the account is a side of; the new message's number, or null. */
  post(userId: string, linkId: string, body: string, now: string, maxPerDay: number): Promise<number | 'too_many' | null>;
  messages(userId: string, linkId: string, after: number): Promise<PracticeMessageRecord[]>;
}
