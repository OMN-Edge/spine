/** Clinic apps and "Sign in with Spine" (the server's `routes/apps.ts`, docs/integrations.md, SECURITY.md M-61). */
import { path, req, post, put } from './http';
import type { ClinicPlan } from 'spine-core/billing/clinic-plans';
import type { InvoiceRow, Paged } from './types';

export const APP_SCOPES = ['openid', 'email', 'profile', 'health', 'visits', 'links', 'practice', 'clinic'] as const;
export type AppScope = typeof APP_SCOPES[number];

/** An app as the consent page shows it: open, and only for a return address it registered. */
export interface AppForConsent { id: string; name: string; box_key: string; sign_key: string; /** Which version of the app this is: an approval names it, so a change made while the window is open is not approved unseen. */ version: number }
/** What an app did, and what the person did about it: the kind and the time, never what was sent (docs/integrations.md, "What happened"). */
export interface AppLogEntry { kind: 'allowed' | 'signed_in' | 'sent' | 'refused' | 'study_taken' | 'study_declined' | 'study_expired' | 'history_window' | 'inbox_ended' | 'ended' | 'dropbox_keyed' | 'clinic_created' | 'recovery_replaced' | 'member_rekeyed'; at: string; clinic?: string | null; by?: string | null }
/** A key of one of the person's clinics that changed in the last month (SECURITY.md M-62): a new drop-box key, or a clinic made under their account; who made it. */
export interface AppAlert { kind: 'dropbox_keyed' | 'clinic_created' | 'recovery_replaced' | 'member_rekeyed'; at: string; clinic: string | null; by: string | null }

export interface AppGrant {
  id: string; app: AppForConsent | null; scopes: AppScope[]; profile_id: string | null; inbox_id: string | null;
  state: 'open' | 'ended'; created_at: string; updated_at: string; ended_at: string | null;
  /** Where the window for the app to send the patient's whole history stands (an inbox's first hours, or one the patient opened): when it ends, whether one may be opened now, and when it may be. */
  history?: { open_until: string | null; may_open: boolean; next_at: string | null; hours: number } | null;
  alerts?: AppAlert[];
}
export interface ClinicApp {
  id: string; name: string; contact: string; redirect_uris: string[]; sign_key: string; box_key: string; confidential: boolean;
  state: 'review' | 'open' | 'declined'; review_note: string | null; created_at: string; updated_at: string;
  /** When its keys were last replaced, and when a person last looked at it; whether a sealed copy of its key file is kept. */
  keys_changed_at: string | null; reviewed_at: string | null; has_sealed_keys: boolean;
}
/** An app as the support job sees it: who registered it, or that nobody has it since its developer's account was deleted. */
export type DeskApp = ClinicApp & { owner_email: string | null; needs_developer: boolean; /** How it stands with paying for its clinics; null where it has none of that yet. */ billing: { free_until: string; status: string | null; unpaid_since: string | null; stops_at: string | null } | null };
export type ClinicAppFields = Pick<ClinicApp, 'name' | 'contact' | 'redirect_uris' | 'sign_key' | 'box_key'>;
export type ClinicAppDetails = Pick<ClinicApp, 'name' | 'contact' | 'redirect_uris'>;
/** What an app used, month by month, and holds now (the server's `apps/usage.ts`), for billing it later. */
export const APP_METRICS = ['sign_ins', 'people', 'deliveries', 'delivery_bytes', 'records_written', 'bytes_written', 'records_read', 'bytes_read'] as const;
export type AppMetric = typeof APP_METRICS[number];
export interface AppUsage { months: Array<{ month: string; amounts: Partial<Record<AppMetric, number>> }>; now: { connected: number; clinics: number; stored_bytes: number; patients: number; treated: number } }
/** What an app's clinics used and cost, and how it stands with paying (the server's `billing/clinics.ts`); sums in the minor unit. */
export type ClinicBillingView = { enabled: false } | {
  enabled: true; currency: string | null; prices: Record<ClinicPlan | 'storage', number> | null; free_until: string;
  period: { from: string; to: string; /** It began in the free months: nothing of it is charged. */ free: boolean };
  clinics: Array<{ id: string; name: string; treated: number; patients: number; stored_bytes: number; read_bytes: number; /** Null where it costs nothing. */ charge: { plan: ClinicPlan; extra: number; total_minor: number | null } | null }>;
  total_minor: number | null; ceiling_minor: number | null; /** A month that waits for the developer to agree to it. */ over: { total_minor: number } | null;
  subscription: { status: string; live: boolean; ends_at: string | null } | null; had_plan: boolean; /** Its last billing ended with a month never paid: it is settled with support before another is set up. */ month_unpaid: boolean;
  unpaid_since: string | null; stops_at: string | null; /** Its clinics can add no records. */ stopped: boolean;
};
export type GuideName = 'integrations' | 'clinic-backbone';
export interface ConsentInbox { id: string; profile_id: string; public_key: string; sealed_private_key: string; token_hash: string; clinic_pin: string }

export const appsApi = {
  apps: {
    /** An open app, by its id, for a return address it registered; 404 otherwise. */
    forConsent: (id: string, redirectUri: string) => req<{ app: AppForConsent }>(`${path`/api/oauth/apps/${id}`}?${new URLSearchParams({ redirect_uri: redirectUri })}`),
    consent: (body: { client_id: string; version: number; redirect_uri: string; scope: AppScope[]; state?: string; nonce?: string; code_challenge: string; code_challenge_method: 'S256'; sealed: string | null; inbox?: ConsentInbox; practice?: string; page_sealed?: string; copy_key_version?: number; app_pin?: string }) =>
      post<{ redirect: string }>('/api/oauth/consent', body),
    /** Which key for this app's copies of the chart the device makes now (the server counts the versions), and the app's signing key as the device pinned it with the approval (`crypto/app-pin.ts`). */
    copyKey: (id: string) => req<{ version: number; pin: string | null }>(path`/api/oauth/apps/${id}/copy-key`),
    /** The labels of the keys this account keeps for the app's clinics, and whether it may (a second step at sign-in): docs/clinic-backbone.md, step 11. */
    memberKeys: (id: string) => req<{ second_step: boolean }>(path`/api/oauth/apps/${id}/member-keys`),
    /** The labels to make the keys from, as they are about to be made and sealed to a clinic sign-in's page: each clinic's log says so. `403 second_step` without one. */
    openMemberKeys: (id: string) => req<{ slots: string[] }>(path`/api/oauth/apps/${id}/member-keys/open`, { method: 'POST' }),
    /** The app's clinic an appointment link is for, and its drop box's key (null when it has none, or waits for a new one): 404 for a clinic not of this app. */
    clinic: (id: string, clinic: string) => req<{ clinic: { id: string; name: string }; dropbox: { version: number; public_key: string; certificate: string | null } | null }>(path`/api/oauth/apps/${id}/clinics/${clinic}`),
    /** The key for the app's copies alone, within an approval that stands: where to go back to, with a code or an error (`prompt=unlock`, or a returning person whose app's page asked for it). */
    unlock: (body: { client_id: string; redirect_uri: string; scope: AppScope[]; state?: string; nonce?: string; code_challenge: string; code_challenge_method: 'S256'; sealed: string; page_sealed: string; copy_key_version: number }) =>
      post<{ redirect: string }>('/api/oauth/unlock', body),
    /** The same request the app sent, asked to be answered with no window (`prompt=none`): where to go back to, with a code or an error. 404 when the app or the address is not one Spine knows. */
    silent: (body: Record<string, string>) => post<{ redirect: string }>('/api/oauth/silent', body),
    grants: () => req<{ grants: AppGrant[] }>('/api/app-grants'),
    endGrant: (id: string) => post<{ ok: boolean }>(path`/api/app-grants/${id}/end`, {}),
    /** The patient lets the app send their history now: a window of the larger limits for a few hours, once a day at most. */
    openHistory: (id: string) => post<{ ok: boolean; open_until: string }>(path`/api/app-grants/${id}/history`, {}),
    grantLog: (id: string) => req<{ entries: AppLogEntry[] }>(path`/api/app-grants/${id}/log`),
    mine: () => req<{ apps: ClinicApp[] }>('/api/clinic-apps'),
    register: (fields: ClinicAppFields & { confidential: boolean }) => post<{ app: ClinicApp; client_secret: string | null }>('/api/clinic-apps', fields),
    change: (id: string, fields: ClinicAppDetails) => put<{ app: ClinicApp }>(path`/api/clinic-apps/${id}`, fields),
    replaceKeys: (id: string, keys: Pick<ClinicApp, 'sign_key' | 'box_key'>) => put<{ app: ClinicApp }>(path`/api/clinic-apps/${id}/keys`, keys),
    keepSealedKeys: (id: string, sealed: string | null) => put<{ ok: boolean }>(path`/api/clinic-apps/${id}/sealed-keys`, { sealed }),
    sealedKeys: (id: string) => req<{ sealed: string }>(path`/api/clinic-apps/${id}/sealed-keys`),
    newSecret: (id: string) => post<{ client_secret: string }>(path`/api/clinic-apps/${id}/secret`, {}),
    waiting: () => req<{ apps: DeskApp[] }>('/api/admin/clinic-apps'),
    usage: (id: string) => req<AppUsage>(path`/api/clinic-apps/${id}/usage`),
    /** What its clinics cost; `paid` for a page the developer has just come back to. */
    billing: (id: string, paid = false) => req<ClinicBillingView>(`${path`/api/clinic-apps/${id}/billing`}${paid ? '?paid=1' : ''}`),
    billingCheckout: (id: string, ceilingMinor: number) => post<{ url: string }>(path`/api/clinic-apps/${id}/billing/checkout`, { ceiling_minor: ceilingMinor }),
    /** The page to agree to a month above the maximum on, or to change the maximum. */
    billingCeiling: (id: string) => post<{ url: string }>(path`/api/clinic-apps/${id}/billing/ceiling`, {}),
    billingPortal: (id: string) => post<{ url: string }>(path`/api/clinic-apps/${id}/billing/portal`, {}),
    billingRetry: (id: string) => post<{ status: 'paid' | 'declined' | 'nothing' } | { status: 'confirm'; url: string }>(path`/api/clinic-apps/${id}/billing/retry`, {}),
    billingRenewal: (id: string, renews: boolean) => put<{ renews: boolean; ends_at: string | null }>(path`/api/clinic-apps/${id}/billing/renewal`, { renews }),
    billingInvoices: (id: string, page = 1) => req<{ invoices: InvoiceRow[] } & Paged>(path`/api/clinic-apps/${id}/billing/invoices?page=${page}&limit=12`),
    billingInvoicePdf: (id: string, ref: string) => post<{ url: string }>(path`/api/clinic-apps/${id}/billing/invoices/pdf`, { ref }),
    usageForDesk: (id: string) => req<AppUsage>(path`/api/admin/clinic-apps/${id}/usage`),
    /** A guide for whoever builds an app, as Markdown (public). */
    guide: (name: GuideName) => req<{ name: GuideName; title: string; markdown: string }>(path`/api/developer-guides/${name}`),
    decide: (id: string, decision: 'open' | 'declined', note: string) => post<{ ok: boolean }>(path`/api/admin/clinic-apps/${id}/decision`, { decision, note }),
    /** Gives an app whose developer's account was deleted to the account of this address. */
    give: (id: string, email: string) => post<{ ok: boolean }>(path`/api/admin/clinic-apps/${id}/developer`, { email }),
  },
};
