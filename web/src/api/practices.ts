/** Doctors on Spine (the server's `routes/practices.ts`, SECURITY.md M-60): a practice, the connections with it, asks, shares addressed to a doctor, sealed messages. */
import { path, req, post, put, del } from './http';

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
}

export type PracticeProfileFields = Pick<PublicPractice, 'title' | 'name' | 'practises' | 'about' | 'languages' | 'hours' | 'places' | 'photo'>;

interface LinkBase { id: string; state: 'open' | 'ended'; via: 'code' | 'profile' | 'link'; created_at: string; ended_at: string | null; last_at: string | null; last_mine: boolean; unread: boolean; pin: string | null }

/** A doctor the patient is connected with, and the links addressed to them that are live. */
export interface PatientConnection extends LinkBase { doctor: PublicPractice; grants: Array<{ share_id: string; ends_at: string }> }
/** A patient connected with the practice, what they address to it now, and their public key. */
export interface PracticePatient extends LinkBase { name: string | null; public_key: string | null; grants: Array<{ share_id: string; wrapped_key: string; ends_at: string }> }
export interface ConnectionAsk { id: string; share_id: string; note: string; created_at: string; doctor: PublicPractice }
export interface SealedPracticeMessage { seq: number; mine: boolean; body: string; at: string }
export interface WaitingPractice {
  user_id: string; email: string | null; title: string; name: string; practises: string; places: string[]; profile: string;
  register: { body: PracticeRegisterBody | null; number: string | null; link: string | null; found: RegisterEntry | null; asked: boolean; at: string | null };
}

/** A clinic's software the patient connected (the server's `routes/inboxes.ts`, docs/integrations.md). */
export interface ClinicInbox { id: string; label: string; profile_id: string; public_key: string; sealed_private_key: string; clinic_pin: string | null; state: 'open' | 'ended'; created_at: string; ended_at: string | null; last_at: string | null; waiting: number }

export const practiceApi = {
  practice: {
    mine: () => req<{ practice: OwnPractice | null }>('/api/practice'),
    save: (fields: PracticeProfileFields) => put<{ practice: OwnPractice }>('/api/practice', fields),
    register: (entry: { body: PracticeRegisterBody; number?: string; link?: string }) => post<{ state: 'open' | 'review'; found: RegisterEntry | null }>('/api/practice/register', entry),
    patients: () => req<{ patients: PracticePatient[]; asks: Array<{ id: string; share_id: string; created_at: string; state: 'waiting' }> }>('/api/practice/patients'),
    ask: (shareId: string, note: string) => post<{ ok: boolean }>('/api/practice/asks', { share_id: shareId, note }),
    /** A practice's public profile, by its address; 404 when none is open there. */
    profile: (slug: string) => req<{ practice: PublicPractice }>(path`/api/dr/${slug}`),
    waiting: () => req<{ practices: WaitingPractice[] }>('/api/admin/practices'),
    decide: (userId: string, decision: 'open' | 'declined', note: string) => post<{ ok: boolean }>(path`/api/admin/practices/${userId}/decision`, { decision, note }),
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
    create: (inbox: { id: string; label: string; profile_id: string; public_key: string; sealed_private_key: string; token_hash: string }) => post<{ ok: boolean }>('/api/inboxes', inbox),
    end: (id: string) => post<{ ok: boolean }>(path`/api/inboxes/${id}/end`, {}),
    pin: (id: string, pin: string) => put<{ ok: boolean }>(path`/api/inboxes/${id}/pin`, { pin }),
    deliveries: (id: string) => req<{ deliveries: Array<{ id: string; body: string; created_at: string }> }>(path`/api/inboxes/${id}/deliveries`),
    take: (id: string, delivery: string) => del<{ ok: boolean }>(path`/api/inboxes/${id}/deliveries/${delivery}`),
    reply: (id: string, body: string) => post<{ ok: boolean }>(path`/api/inboxes/${id}/replies`, { body }),
  },
};
