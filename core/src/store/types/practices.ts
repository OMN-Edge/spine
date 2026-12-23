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

/** How a patient came to a practice: its code at the desk, its profile's address, a doctor's request after reading a link, or ticking it when they signed in to a clinic's app with Spine. */
export type PracticeVia = 'code' | 'profile' | 'link' | 'clinic';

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

/** The college certificate a doctor gave: where its bytes are in the object store, and their fingerprint (SHA-256, hex). */
export interface PracticeCertificateRecord {
  user_id: string;
  object_key: string;
  content_type: string;
  size: number;
  fingerprint: string;
  uploaded_at: string;
}

/**
 * What is kept of a register entry an account gave (docs/doctors.md, "What is kept"): outlives the account, with `user_id` emptied. A fraud keeps the
 * account's email, the profile as written (JSON) and the certificate (its object key) until a person deletes the row.
 */
export interface PracticeTrailRecord {
  id: string;
  user_id: string | null;
  register_body: PracticeRegister;
  register_number: string;
  name: string;
  fingerprint: string | null;
  fraud: boolean;
  /** The account a fraud's rows came from, kept after `user_id` is emptied: its rows are kept and deleted together. */
  fraud_of: string | null;
  fraud_note: string | null;
  email: string | null;
  profile: string | null;
  certificate_key: string | null;
  certificate_type: string | null;
  account_gone: boolean;
  created_at: string;
  updated_at: string;
}

export interface PracticeRepository {
  // The doctor's own practice.
  mine(userId: string): Promise<PracticeRecord | null>;
  /** Makes the practice if there is none (a new slug, `draft`), then writes the fields. */
  save(userId: string, fields: PracticeFields, slug: string, now: string): Promise<PracticeRecord>;
  /** Records the register entry a doctor gave and what the lookup found; the practice then waits for a person (`review`), unless it was declined as a fraud. */
  setRegister(userId: string, entry: { body: PracticeRegister; number: string; link: string | null; found: string | null }, now: string): Promise<void>;
  /** Sends a practice back to a person (a new name, a new certificate): `review`, unless it is still being written or declined. */
  toReview(userId: string, now: string): Promise<void>;
  /** Whether a person declined this account's practice as a fraud: it then stays declined, whatever it sends. */
  declinedAsFraud(userId: string): Promise<boolean>;

  // The certificate and what is kept of each entry.
  certificate(userId: string): Promise<PracticeCertificateRecord | null>;
  /** Keeps the account's certificate, replacing any; returns the object key of the one it replaced, if any. */
  setCertificate(userId: string, record: Omit<PracticeCertificateRecord, 'user_id'>): Promise<string | null>;
  /** Whether a fraud row still holds this object (then it is not removed with the account or a replacement). */
  certificateHeld(objectKey: string): Promise<boolean>;
  /** Writes down a register entry with the name and the certificate's fingerprint, once for each number and certificate. */
  remember(userId: string, entry: { body: PracticeRegister; number: string; name: string; fingerprint: string | null }, id: string, now: string): Promise<void>;
  /** The rows of other accounts (or of deleted ones) with the same number in the same register, or the same certificate, and this account's own if it was declined as a fraud; frauds first. */
  seenBefore(userId: string, entry: { body: PracticeRegister; number: string; fingerprint: string | null }): Promise<PracticeTrailRecord[]>;
  /**
   * Declines a practice as a fraud, whatever its state: the practice is declined with the note, every connection with it ends (by the practice, so no
   * patient reopens it) and what is addressed to it is dropped, and its rows keep the email, the profile and the certificate.
   */
  declineAsFraud(practiceUserId: string, kept: { note: string; email: string | null; profile: string; certificateKey: string | null; certificateType: string | null }, reviewerId: string, now: string): Promise<boolean>;
  /** The frauds kept, one for each account (its newest row), newest first. */
  frauds(): Promise<PracticeTrailRecord[]>;
  /** Deletes a fraud's rows, every one of its account (at the request of the doctor whose name was used); returns the one named, so its certificate can be removed when nothing else holds it. */
  forgetFraud(id: string): Promise<PracticeTrailRecord | null>;
  /** One trail row, for the support job's view of a flag. */
  trail(id: string): Promise<PracticeTrailRecord | null>;

  // Anyone with the address (the profile is public by design).
  bySlug(slug: string): Promise<PracticeRecord | null>;
  /** The practices of these accounts, for the lists that name the other side. */
  ofUsers(userIds: string[]): Promise<PracticeRecord[]>;

  // The operator's side, after the job is checked (SECURITY.md **M-57**).
  waiting(): Promise<PracticeRecord[]>;
  decide(practiceUserId: string, state: 'open' | 'declined', note: string | null, reviewerId: string, now: string): Promise<boolean>;

  // Connections.
  /**
   * Connects a patient with an open practice, or opens again one the patient ended; an open one is returned as it is, and one the practice ended
   * is returned ended (only the doctor's word ends that).
   */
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

/**
 * A clinic's software a patient connected at the desk (docs/integrations.md, SECURITY.md **M-60**): an inbox the clinic writes to with a
 * token only it holds, sealed to a key pair the patient's device made. The server keeps the hash of the token, sealed deliveries until the
 * patient's device takes them in, and the device's sealed replies until the clinic takes them.
 */
export interface InboxRecord {
  id: string;
  user_id: string;
  /** What the patient called it ("Clinica Albastră"), on their device's screens; the server shows it to nobody else. */
  label: string;
  /** Whose records what it sends goes into, by the profile's random id: the person whose records were open when it was connected. */
  profile_id: string;
  public_key: string;
  sealed_private_key: string;
  token_hash: string;
  /** The clinic's signing key, pinned by the patient's device on the first delivery, sealed under the account key. */
  clinic_pin: string | null;
  /** The registered app it was made for, when a person allowed one ("Sign in with Spine"); null for one connected by a code at the desk. */
  app_id: string | null;
  state: 'open' | 'ended';
  created_at: string;
  ended_at: string | null;
  last_at: string | null;
  /** When the window for sending the patient's whole history that the patient opened under Account ends; null if they never opened one (the first hours of the inbox have their own). */
  history_until: string | null;
}

export interface InboxDeliveryRecord { id: string; inbox_id: string; body: string; size: number; created_at: string }
export interface InboxReplyRecord { id: string; inbox_id: string; body: string; created_at: string }

/** A large file a clinic is sending to a patient's inbox, or has sent and the patient's device has not yet taken (docs/integrations.md, "A large file in a visit"). */
export interface InboxStudyRecord {
  id: string;
  inbox_id: string;
  user_id: string;
  /** The sealed object's bytes. */
  size: number;
  /** A bucket's upload session address; null on a disk. */
  session: string | null;
  /** The hash of the token a disk's pieces carry; null for a bucket. */
  token_hash: string | null;
  state: 'sending' | 'ready';
  created_at: string;
  expires_at: string;
}

export interface InboxRepository {
  create(userId: string, inbox: Pick<InboxRecord, 'id' | 'label' | 'profile_id' | 'public_key' | 'sealed_private_key' | 'token_hash' | 'created_at'> & { app_id?: string | null; clinic_pin?: string | null }): Promise<void>;
  /** The account's inboxes, each with how many deliveries wait in it. */
  list(userId: string): Promise<Array<InboxRecord & { waiting: number }>>;
  /**
   * The patient opens a window for sending their history: `history_until` becomes `until` if it is still `from` (what the caller read; none is null), so two presses open one.
   * Only an open inbox of this account. False when it was not changed.
   */
  openHistory(userId: string, inboxId: string, until: string, from: string | null): Promise<boolean>;
  end(userId: string, inboxId: string, now: string): Promise<boolean>;
  pin(userId: string, inboxId: string, pin: string): Promise<boolean>;
  deliveries(userId: string, inboxId: string): Promise<InboxDeliveryRecord[]>;
  take(userId: string, inboxId: string, deliveryId: string): Promise<boolean>;
  reply(userId: string, inboxId: string, reply: InboxReplyRecord): Promise<boolean>;

  // The clinic's side, which has no account: the token is the proof, found by its hash.
  byToken(inboxId: string, tokenHash: string): Promise<InboxRecord | null>;
  /**
   * Keeps a delivery in an open inbox, unless `maxWaiting` wait already, or they would pass `maxBytes`, or what waits in all the account's inboxes
   * would pass `maxAccountBytes` (one account cannot fill the server with inboxes).
   */
  deliver(inboxId: string, delivery: InboxDeliveryRecord, maxWaiting: number, maxBytes: number, maxAccountBytes: number, caps?: { totalBytes?: number; appBytes?: number }): Promise<'ok' | 'full'>;
  /** The deliveries waiting, oldest first, as many as fit in `maxBytes` of bodies (at least one), and whether more wait. */
  deliveriesPage(userId: string, inboxId: string, maxBytes: number): Promise<{ deliveries: InboxDeliveryRecord[]; more: boolean }>;
  /** The replies waiting for the clinic, removed as they are given. */
  takeReplies(inboxId: string): Promise<InboxReplyRecord[]>;

  // Large files in a visit.
  /**
   * Keeps the study's row in an open inbox, in one statement, unless the inbox already holds `maxStudies`, or the bytes of what waits in all the account's inboxes
   * with this one's would pass `maxAccountBytes`, or those of all the app's studies would pass `maxAppBytes`. A study past its time, not yet swept, is not counted. False,
   * with nothing kept, then.
   */
  startStudy(study: InboxStudyRecord, maxStudies: number, maxAccountBytes: number, maxAppBytes?: number): Promise<boolean>;
  study(studyId: string): Promise<InboxStudyRecord | null>;
  /** A bucket's session address, kept once the bucket made it (after the room was kept, so a session is never left without a row). */
  setStudySession(studyId: string, session: string): Promise<void>;
  /** A new token for a disk study's pieces (the request that started it was sent again): the one given before stops working. */
  setStudyToken(studyId: string, tokenHash: string): Promise<void>;
  /** Marks it finished, once: false when it was not sending (finished already, or gone). `expiresAt` is how long the patient's device has to take it. */
  finishStudy(studyId: string, inboxId: string, expiresAt: string): Promise<boolean>;
  /** Removes the row; false when there was none. */
  endStudy(studyId: string): Promise<boolean>;
  /** The studies of one of the person's inboxes: none of an inbox that is someone else's (S-157). */
  studiesOfInbox(userId: string, inboxId: string): Promise<InboxStudyRecord[]>;
  studiesOfUser(userId: string): Promise<InboxStudyRecord[]>;
  /** Those in inboxes made for an app (`appId`), whoever the patient: the app was closed or deleted. */
  studiesOfApp(appId: string): Promise<InboxStudyRecord[]>;
  /** Those past their time, sending or ready, at most `limit`. */
  expiredStudies(now: string, limit: number): Promise<InboxStudyRecord[]>;
  /** Every id with a row, for finding objects nothing names. */
  studyIds(): Promise<string[]>;
}

/**
 * A clinic's app registered with Spine (docs/integrations.md, SECURITY.md **M-61**): what "Sign in with Spine" knows of it. Its id is the app's
 * client_id; its keys are the app's own, public halves only.
 */
export interface ClinicAppRecord {
  id: string;
  /** The account that registered it, or the one the support job gave it to; null while it waits for a new developer (its developer's account was deleted). */
  user_id: string | null;
  name: string;
  contact: string;
  redirect_uris: string[];
  /** Ed25519: what the app signs a delivery with. */
  sign_key: string;
  /** X25519: what a person's device seals to the app. */
  box_key: string;
  /** The hash of the app's secret, for an app on a server; null for one that proves itself by PKCE alone. */
  secret_hash: string | null;
  /** When its keys were last replaced; null if never. */
  keys_changed_at: string | null;
  /** Counted up each time what a person approves changes (its name, contact, return addresses or keys): an approval of an earlier version needs the window again. */
  version: number;
  /** Whether its owner keeps a sealed copy of its key file here (the copy itself is read by `sealedKeys`). */
  has_sealed_keys: boolean;
  state: 'review' | 'open' | 'declined';
  review_note: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * What a person allowed an app, in two parts: as a patient (the scopes, whose records it sends to, and the inbox made for it), and as someone of a clinic
 * (`clinic_scopes`). A dentist can be both at one app, so an approval of one part leaves the other as it was; ending the app ends both.
 */
export interface AppGrantRecord {
  id: string;
  user_id: string;
  app_id: string;
  /** What they allowed as a patient; none for someone who only works at a clinic. */
  scopes: string[];
  /** What they allowed as someone of a clinic, `clinic` among them; none for a patient. */
  clinic_scopes: string[];
  profile_id: string | null;
  inbox_id: string | null;
  state: 'open' | 'ended';
  created_at: string;
  updated_at: string;
  ended_at: string | null;
  /** The app's `version` the person last approved as a patient, in the window (a clinic sign-in, always in the window, does not move it); null for an approval made before this was kept, which counts as version 0 (every app had 0 then). */
  approved_version: number | null;
  /** Which of this person's keys for the app's copies of their chart is current: their device makes it from their account key and this number. One until they end the approval and approve again, which counts it up. */
  copy_key_version: number;
  /** The app's signing key as the person's device pinned it at the approval, sealed under their account key; null for an approval from before pins were kept. */
  app_pin: string | null;
}

/**
 * What happened between a person and an app (docs/integrations.md, "What happened"): `allowed` (the person allowed it, or allowed it again),
 * `signed_in` (the app exchanged a sign-in's code), `sent` (it sent something to the person's inbox; `ref` the delivery's id), `taken` (the person's
 * device took that in), `inbox_ended` (the person disconnected the inbox, sign-in still works) and `ended` (the person ended all of it, or deleted
 * their account).
 */
export const APP_EVENT_KINDS = ['allowed', 'signed_in', 'sent', 'taken', 'refused', 'study_taken', 'study_declined', 'study_expired', 'history_window', 'inbox_ended', 'ended', 'dropbox_keyed', 'clinic_created', 'recovery_replaced', 'member_rekeyed', 'member_added', 'member_role', 'member_removed', 'member_key'] as const;
export type AppEventKind = typeof APP_EVENT_KINDS[number];
/** The kinds an app reads in its feed: what it cannot learn otherwise. */
export const APP_FEED_KINDS: readonly AppEventKind[] = ['taken', 'refused', 'study_taken', 'study_declined', 'study_expired', 'history_window', 'inbox_ended', 'ended', 'member_added', 'member_role', 'member_removed', 'member_key'];
/** Who works at which of the app's clinics, as it changes (SECURITY.md M-62): the app gives and takes its own data's access by them. In the feed, never in the person's log. */
export const APP_MEMBER_KINDS: readonly AppEventKind[] = ['member_added', 'member_role', 'member_removed', 'member_key'];
/** The kinds the person reads in their log: what the app did, and what they did about it. */
export const APP_LOG_KINDS: readonly AppEventKind[] = ['allowed', 'signed_in', 'sent', 'refused', 'study_taken', 'study_declined', 'study_expired', 'history_window', 'inbox_ended', 'ended', 'dropbox_keyed', 'clinic_created', 'recovery_replaced', 'member_rekeyed'];
/** The kinds the person is shown beside the app without opening its log: a key of one of their clinics changed (SECURITY.md M-62). */
export const APP_ALERT_KINDS: readonly AppEventKind[] = ['dropbox_keyed', 'clinic_created', 'recovery_replaced', 'member_rekeyed'];
/** What an event adds to its kind, coarse and never content: a study's id, why a delivery was refused, how many files were not taken in, when a window ends, for a key change the clinic's name and who made it, and for a change of who works at a clinic the member's id, their role and why they left (the clinic's id is the event's `ref`). */
export type AppEventDetail = Partial<Record<'study' | 'reason' | 'until' | 'clinic' | 'by' | 'member' | 'role', string>> & Partial<Record<'skipped', number>>;
export interface AppEventRecord { id: string; app_id: string; grant_id: string; sub: string; inbox_id: string | null; kind: AppEventKind; ref: string | null; detail?: AppEventDetail | null; at: string }

/** A sign-in's one-time code, by its hash. */
export interface OAuthCodeRecord {
  code_hash: string;
  app_id: string;
  user_id: string;
  redirect_uri: string;
  code_challenge: string;
  nonce: string | null;
  scopes: string[];
  sealed: string | null;
  /** The key for the app's copies of the person's chart, sealed by their device to the key the app's page made for this sign-in (`page_key`); null when the page sent none. */
  page_sealed: string | null;
  expires_at: string;
  created_at: string;
}

export type ClinicAppFields = Pick<ClinicAppRecord, 'name' | 'contact' | 'redirect_uris' | 'sign_key' | 'box_key'>;
/** What changing an app changes: never its keys, which are replaced on their own (`replaceKeys`). */
export type ClinicAppDetails = Pick<ClinicAppRecord, 'name' | 'contact' | 'redirect_uris'>;

/**
 * What an app used, counted month by month for billing it later (docs/integrations.md, "What an app uses"): `sign_ins` (tokens given), `people`
 * (different people who signed in), `deliveries` and `delivery_bytes` (visits and link requests sent to inboxes), `records_written`,
 * `bytes_written`, `records_read` and `bytes_read` (on the clinic backbone).
 */
export const APP_METRICS = ['sign_ins', 'people', 'deliveries', 'delivery_bytes', 'records_written', 'bytes_written', 'records_read', 'bytes_read'] as const;
export type AppMetric = typeof APP_METRICS[number];
export interface AppUsageMonth { month: string; amounts: Partial<Record<AppMetric, number>> }
/** What an app holds now: the people who allowed it and have not ended it, and its clinics on the backbone with the bytes they keep. */
/**
 * What an app holds now: the people who allow it, its clinics and their bytes, and their patients (docs/integrations.md, "What an app uses"): every
 * patient of a clinic has a care file, so `patients` counts the care files of its clinics, and `treated` those with anything written to them since
 * the month began (a record, a state, a version of a patient's copy, a deposit filed into it).
 */
export interface AppStanding { connected: number; clinics: number; stored_bytes: number; patients: number; treated: number }

export interface AppRepository {
  // The account that registers apps.
  register(userId: string, app: ClinicAppFields & { id: string; secret_hash: string | null }, now: string): Promise<void>;
  /** The apps this account registered. */
  mine(userId: string): Promise<ClinicAppRecord[]>;
  /** Changes an app's name, contact and addresses; it then waits for a person again. */
  change(userId: string, appId: string, app: ClinicAppDetails, now: string): Promise<boolean>;
  /** Replaces its public keys: it waits for a person again, says when its keys changed, and the sealed copy of the old key file goes. */
  replaceKeys(userId: string, appId: string, keys: Pick<ClinicAppRecord, 'sign_key' | 'box_key'>, now: string): Promise<boolean>;
  /** Keeps (or with null, removes) the key file sealed under the owner's account key. */
  keepSealedKeys(userId: string, appId: string, sealed: string | null, now: string): Promise<boolean>;
  /** The sealed key file, to its owner only. */
  sealedKeys(userId: string, appId: string): Promise<string | null>;
  /** A new secret for the app (its hash), or none. */
  setSecret(userId: string, appId: string, secretHash: string | null, now: string): Promise<boolean>;

  // Anyone the app sends to Spine, and the token route: an app is public by its id (its name and its addresses are what a person is shown).
  byId(appId: string): Promise<ClinicAppRecord | null>;

  // The operator's side, after the support job is checked.
  waiting(): Promise<ClinicAppRecord[]>;
  /** The apps open now, for the support job to close one that misbehaves. */
  opened(): Promise<ClinicAppRecord[]>;
  /** Opens or declines an app waiting for review. */
  decide(appId: string, state: 'open' | 'declined', note: string | null, reviewerId: string, now: string): Promise<boolean>;
  /** Gives an app that waits for a new developer to an account, which can change it from then on; false when it has a developer, or there is no such app. */
  give(appId: string, userId: string, now: string): Promise<boolean>;
  /** Closes an open app: declined with the note, every grant of it ended, its codes gone, and every inbox made for it ended (what waits in them too). */
  close(appId: string, note: string, reviewerId: string, now: string): Promise<boolean>;
  /** A grant by its id, for the userinfo route: the access token names the grant, never the account. */
  grantById(grantId: string): Promise<AppGrantRecord | null>;

  // What a person allowed.
  /**
   * Keeps what the person allowed the app, replacing what they allowed it before in the same part: as someone of a clinic when the scopes hold `clinic`, as a
   * patient otherwise. After they ended the app, the other part starts empty. Returns the inbox it had, if another, to end.
   */
  allow(userId: string, grant: Pick<AppGrantRecord, 'id' | 'app_id' | 'scopes' | 'profile_id' | 'inbox_id'> & { /** The app's key pinned by the device; the one kept stays when none is given. */ app_pin?: string | null; /** The version of the app the person was shown; the current one when not given. */ approved_version?: number }, now: string): Promise<string | null>;
  grants(userId: string): Promise<AppGrantRecord[]>;
  grantOf(userId: string, appId: string): Promise<AppGrantRecord | null>;
  /** Ends what the person allowed; returns the grant as it was, so its inbox is ended too. */
  endGrant(userId: string, grantId: string, now: string): Promise<AppGrantRecord | null>;

  // Codes.
  putCode(userId: string, code: Omit<OAuthCodeRecord, 'user_id'>): Promise<void>;
  /** Takes a code once: it is gone after this, whether or not it is used. Null when there is none or it has passed its time. */
  takeCode(codeHash: string, now: string): Promise<OAuthCodeRecord | null>;

  // What the app used (no acting user: the server counts what an app did, and the app's owner and the support job read it).
  /** Adds to this month's counts. */
  count(appId: string, month: string, amounts: Partial<Record<AppMetric, number>>): Promise<void>;
  /** Counts a person (by their grant) once a month in `people`; true when this was their first this month. Earlier months' rows go. */
  countPerson(appId: string, month: string, grantId: string): Promise<boolean>;
  /** Removes who counted in the months before `month` (`YYYY-MM`), for every app, so a person's random id is kept for its month only; returns how many. */
  prunePeople(month: string): Promise<number>;
  /** The counts of the months from `since` (`YYYY-MM`), newest first. */
  usage(appId: string, since: string): Promise<AppUsageMonth[]>;
  /** What it holds now; `monthStart` is when this month began (an ISO time), for `treated`. */
  standing(appId: string, monthStart: string): Promise<AppStanding>;

  // What happened (the kinds and times, never what was sent).
  /** Keeps one event of the person's. */
  record(userId: string, event: AppEventRecord): Promise<void>;
  /** Keeps an "ended" event for each app the account allowed and has not ended, without the account: called just before it is deleted. An id kept already is left as it is. */
  recordGone(userId: string, events: AppEventRecord[]): Promise<void>;
  /** The person's log for one grant of theirs, of `kinds`, from `since`, newest first. */
  log(userId: string, grantId: string, kinds: readonly AppEventKind[], since: string, limit: number): Promise<AppEventRecord[]>;
  /** An app's feed (no acting user: the app proved itself): its events of `kinds` after the cursor and up to `until`, from `since`, oldest first. */
  feed(appId: string, kinds: readonly AppEventKind[], after: { at: string; id: string } | null, since: string, until: string, limit: number): Promise<AppEventRecord[]>;
  /** Removes, for every account, the events older than `before`, and those kept without an account older than `goneBefore`; returns how many. */
  pruneEvents(before: string, goneBefore: string): Promise<number>;
}
