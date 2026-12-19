/** Doctors on Spine (the server's `routes/practices.ts`, SECURITY.md M-60): a practice, the connections with it, asks, shares addressed to a doctor, sealed messages. */
import { appFetch } from '../core/client';
import { ApiError, apiError, path, req, post, put, del } from './http';

/** The first `n` bytes of a body, and no more read: the rest is cancelled. */
/** What the device says of a delivery it removes from an inbox (SECURITY.md M-61): everything taken in, some of it, or none of it and why. */
export type DeliveryOutcome = { outcome: 'taken' } | { outcome: 'partly'; skipped: number } | { outcome: 'refused'; reason: 'form' | 'signature' | 'certificate' | 'other' };
const outcomeQuery = (o?: DeliveryOutcome): string => (!o ? '' : o.outcome === 'partly' ? `?outcome=partly&skipped=${o.skipped}` : o.outcome === 'refused' ? `?outcome=refused&reason=${o.reason}` : '?outcome=taken');

export async function readHead(body: ReadableStream<Uint8Array>, n: number): Promise<Uint8Array> {
  const reader = body.getReader();
  const out = new Uint8Array(n);
  let have = 0;
  try {
    while (have < n) {
      const { done, value } = await reader.read();
      if (done) break;
      const take = Math.min(value.length, n - have);
      out.set(value.subarray(0, take), have);
      have += take;
    }
  } finally { await reader.cancel().catch(() => undefined); }
  return have === n ? out : out.slice(0, have);
}

export type PracticeState = 'draft' | 'review' | 'open' | 'declined';
export type PracticeRegisterBody = 'cmsr' | 'cmr' | 'other';

/** A practice as anyone with its address reads it. */
export interface PublicPractice {
  slug: string;
  title: string;
  name: string;
  practises: string;
  about: string;
  languages: string[];
  hours: string;
  places: string[];
  photo: string | null;
  register: { body: PracticeRegisterBody; number: string | null; link: string | null } | null;
  public_key: string | null;
}

export interface RegisterEntry { name: string; number: string; college: string; status: string; specialty: string }

/** The doctor's own view of it. */
export interface OwnPractice extends PublicPractice {
  state: PracticeState;
  review_note: string | null;
  register_found: RegisterEntry | null;
  register_at: string | null;
  /** The college certificate the doctor gave, kept for the support job (docs/doctors.md). */
  certificate: { content_type: string; size: number; uploaded_at: string } | null;
  /** Declined for good: no new entry is offered. */
  final: boolean;
}

export type PracticeProfileFields = Pick<PublicPractice, 'title' | 'name' | 'practises' | 'about' | 'languages' | 'hours' | 'places' | 'photo'>;

interface LinkBase { id: string; state: 'open' | 'ended'; via: 'code' | 'profile' | 'link'; created_at: string; ended_at: string | null; last_at: string | null; last_mine: boolean; unread: boolean; pin: string | null }

/** A doctor the patient is connected with, and the links addressed to them that are live. */
export interface PatientConnection extends LinkBase { doctor: PublicPractice; grants: Array<{ share_id: string; ends_at: string }> }
/** A patient connected with the practice, what they address to it now, and their public key. */
export interface PracticePatient extends LinkBase { name: string | null; public_key: string | null; grants: Array<{ share_id: string; wrapped_key: string; ends_at: string }> }
export interface ConnectionAsk { id: string; share_id: string; note: string; created_at: string; doctor: PublicPractice }
export interface SealedPracticeMessage { seq: number; mine: boolean; body: string; at: string }
/** Another account's entry with the same number or certificate, as the support job's queue shows it. */
export interface PracticeFlag {
  trail_id: string; name: string; register: { body: PracticeRegisterBody; number: string }; why: Array<'number' | 'certificate'>;
  state: PracticeState | 'deleted' | 'fraud'; email: string | null; profile: string | null; certificate: boolean; at: string;
}
export interface WaitingPractice {
  user_id: string; email: string | null; title: string; name: string; practises: string; places: string[]; profile: string;
  register: { body: PracticeRegisterBody | null; number: string | null; link: string | null; found: RegisterEntry | null; asked: boolean; at: string | null; same_name: boolean | null };
  certificate: { content_type: string; size: number; uploaded_at: string } | null;
  flags: PracticeFlag[];
}
/** What is kept of a practice declined as a fraud, until the doctor whose name it used asks for it to be deleted. */
export interface KeptFraud {
  id: string; name: string; register: { body: PracticeRegisterBody; number: string }; email: string | null; note: string | null; account_gone: boolean; certificate: boolean; at: string;
  profile: Partial<PublicPractice> | null;
}

/** A clinic's app the patient allowed to send visits (the server's `routes/inboxes.ts`, docs/integrations.md). */
export interface ClinicInbox { id: string; label: string; profile_id: string; public_key: string; sealed_private_key: string; clinic_pin: string | null; app_id: string | null; state: 'open' | 'ended'; created_at: string; ended_at: string | null; last_at: string | null; waiting: number }

export const practiceApi = {
  practice: {
    mine: () => req<{ practice: OwnPractice | null }>('/api/practice'),
    save: (fields: PracticeProfileFields) => put<{ practice: OwnPractice }>('/api/practice', fields),
    register: (entry: { body: PracticeRegisterBody; number?: string; link?: string }) => post<{ state: 'review'; found: RegisterEntry | null }>('/api/practice/register', entry),
    /** The college certificate, a PDF or a photo, sent as it is. */
    certificate: (file: Blob) => req<{ certificate: NonNullable<OwnPractice['certificate']> }>('/api/practice/certificate', { method: 'PUT', body: file, headers: { 'Content-Type': 'application/octet-stream' } }),
    patients: () => req<{ patients: PracticePatient[]; asks: Array<{ id: string; share_id: string; created_at: string; state: 'waiting' }> }>('/api/practice/patients'),
    ask: (shareId: string, note: string) => post<{ ok: boolean }>('/api/practice/asks', { share_id: shareId, note }),
    /** Whether the patient of a link this doctor reads is connected with the practice already: its page then offers no ask. */
    linkPatient: (shareId: string) => req<{ connected: boolean }>(path`/api/practice/asks/${shareId}`),
    /** A practice's public profile, by its address; 404 when none is open there. */
    profile: (slug: string) => req<{ practice: PublicPractice }>(path`/api/dr/${slug}`),
    waiting: () => req<{ practices: WaitingPractice[] }>('/api/admin/practices'),
    decide: (userId: string, decision: 'open' | 'declined' | 'fraud', note: string) => post<{ ok: boolean }>(path`/api/admin/practices/${userId}/decision`, { decision, note }),
    frauds: () => req<{ frauds: KeptFraud[] }>('/api/admin/practice-frauds'),
    forgetFraud: (id: string) => del<{ ok: boolean }>(path`/api/admin/practice-frauds/${id}`),
    /** The address of a certificate's file for the support job: a waiting practice's (by its account) or a kept fraud's (by its row). */
    certificateUrl: (of: { userId: string } | { trailId: string }) => 'userId' in of ? path`/api/admin/practices/${of.userId}/certificate` : path`/api/admin/practice-trail/${of.trailId}/certificate`,
  },
  connections: {
    list: () => req<{ connections: PatientConnection[]; asks: ConnectionAsk[] }>('/api/connections'),
    connect: (slug: string, via: 'code' | 'profile') => post<{ connection: PatientConnection }>('/api/connections', { slug, via }),
    answer: (askId: string, answer: 'yes' | 'no' | 'never') => post<{ ok?: boolean; connection?: PatientConnection }>(path`/api/connection-asks/${askId}/answer`, { answer }),
    end: (id: string) => post<{ ok: boolean }>(path`/api/connections/${id}/end`, {}),
    pin: (id: string, pin: string) => put<{ ok: boolean }>(path`/api/connections/${id}/pin`, { pin }),
    grant: (shareId: string, connection: string, wrappedKey: string, endsAt: string) => post<{ ok: boolean }>('/api/practice-grants', { share_id: shareId, connection, wrapped_key: wrappedKey, ends_at: endsAt }),
    dropGrant: (shareId: string) => del<{ ok: boolean }>(path`/api/practice-grants/${shareId}`),
    messages: (id: string, after = 0) => req<{ messages: SealedPracticeMessage[] }>(path`/api/connections/${id}/messages?after=${after}`),
    write: (id: string, body: string) => post<{ seq: number; at: string }>(path`/api/connections/${id}/messages`, { body }),
    seen: (id: string) => post<{ ok: boolean }>(path`/api/connections/${id}/seen`, {}),
  },
  inboxes: {
    list: () => req<{ inboxes: ClinicInbox[] }>('/api/inboxes'),
    end: (id: string) => post<{ ok: boolean }>(path`/api/inboxes/${id}/end`, {}),
    pin: (id: string, pin: string) => put<{ ok: boolean }>(path`/api/inboxes/${id}/pin`, { pin }),
    /** What waits, oldest first, as many as fit in about twenty megabytes; `more` says there are more, to be asked for once these are taken. */
    deliveries: (id: string) => req<{ deliveries: Array<{ id: string; body: string; created_at: string }>; more?: boolean }>(path`/api/inboxes/${id}/deliveries`),
    /** Removes a delivery, saying what became of it: the app's feed tells it (`taken`, `partly` with what was left out, `refused` with a coarse reason). */
    take: (id: string, delivery: string, outcome?: DeliveryOutcome) => del<{ ok: boolean }>(`${path`/api/inboxes/${id}/deliveries/${delivery}`}${outcomeQuery(outcome)}`),
    reply: (id: string, body: string) => post<{ ok: boolean }>(path`/api/inboxes/${id}/replies`, { body }),
    /** A large file a clinic sent with a visit (the server's `routes/inboxes.ts`): its sealed size, a range of its sealed bytes, and telling Spine it was taken or declined. */
    studySize: (id: string, study: string) => req<{ study: { size: number } }>(path`/api/inboxes/${id}/studies/${study}`).then(r => r.study.size),
    studyRange: async (id: string, study: string, start: number, end: number): Promise<Uint8Array> => {
      const res = await appFetch(path`/api/inboxes/${id}/studies/${study}/object`, { headers: { Range: `bytes=${start}-${end}` } });
      if (res.status === 206) return new Uint8Array(await res.arrayBuffer());
      if (!res.ok) throw await apiError(res);
      // A proxy that dropped the Range sends the whole study: it is never read whole. From the start, what was asked for is taken and the rest left; from
      // anywhere else it is refused, since reading on to it would be reading all that comes before.
      if (start !== 0 || !res.body) { await res.body?.cancel(); throw new ApiError('the server did not answer the range asked for', 502, 'range'); }
      return readHead(res.body, end + 1);
    },
    /** Lets go of Spine's copy of a study: taken in, or declined (and the visit's delivery id where the device has it), which the app's feed tells. */
    dropStudy: (id: string, study: string, outcome?: 'taken' | 'declined', delivery?: string) => del<{ ok: boolean }>(`${path`/api/inboxes/${id}/studies/${study}`}${outcome ? `?outcome=${outcome}${delivery ? `&delivery=${encodeURIComponent(delivery)}` : ''}` : ''}`),
  },
};
