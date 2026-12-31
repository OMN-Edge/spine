/** The operator's side (the admin page) and the conversation with support, from both ends. */
import { path, req, post, put, del } from './http';
import type { StaffJobs, StaffNotices, StaffPerson, AccountView, SupportKind, SupportRequestRow, DeskRequestRow, DeskThreadRequest, DeskKeyView, Paged, OperatorSetting, AdminAiPage, FairUseSection, AdminChecklist, AdminDashboard } from './types';

export const adminApi = {
  /** The accounts waiting for approval (SPINE_REGISTRATION=approval); only an address in SPINE_ADMIN_EMAILS is let see them. */
  admin: {
    /** What this account may do on the operator's side (the server's `staff/jobs.ts`): the administrator, someone with a job, or neither, and the jobs. */
    role: () => req<{ role: 'admin' | 'staff' | null; jobs: StaffJobs }>('/api/admin/role'),
    /** What waits for support, for Today: counts and the oldest time. */
    today: () => req<{ jobs: StaffJobs; support: { waiting: number; answered: number; oldest_waiting_at: string | null } | null }>('/api/admin/today'),
    /** The people who hold a job, and the administrators the settings name (the server's `routes/staff.ts`). */
    people: () => req<{ people: StaffPerson[] }>('/api/admin/people'),
    addPerson: (email: string, jobs: Pick<StaffJobs, 'support' | 'billing' | 'marketing'>) => post<{ person: StaffPerson }>('/api/admin/people', { email, ...jobs }),
    setJobs: (id: string, jobs: Pick<StaffJobs, 'support' | 'billing' | 'marketing'>) => put<{ person: StaffPerson | null }>(path`/api/admin/people/${id}`, jobs),
    log: (page = 1) => req<Paged & { lines: Array<{ at: string; kind: string; actor: string | null; subject: string | null; detail: Record<string, unknown> | null }> }>(path`/api/admin/log?page=${page}`),
    notices: () => req<{ notices: StaffNotices; time_zone: string | null }>('/api/admin/notices'),
    saveNotices: (n: StaffNotices) => put<{ ok: boolean }>('/api/admin/notices', n),
    findAccounts: (q: string) => post<{ accounts: Array<{ id: string; email: string; name: string | null }> }>('/api/admin/accounts/find', { q }),
    account: (id: string) => req<{ account: AccountView }>(path`/api/admin/accounts/${id}/view`),
    /** What the operator looks at: counts and the plans accounts are on, never a person (the server's `dashboard.ts`). */
    dashboard: () => req<AdminDashboard>('/api/admin/dashboard'),
    /** The Overview's checklist (the server's `admin-checklist.ts`): the setup steps and what needs the operator now, as ids and numbers; the page holds the words. */
    checklist: () => req<AdminChecklist>('/api/admin/checklist'),
    /** The settings the admin page changes: what applies, where it comes from, and whether this account may change them. */
    settings: () => req<{ settings: OperatorSetting[]; can_edit: boolean }>('/api/admin/settings'),
    setSetting: (key: string, value: number | null) => put<{ settings: OperatorSetting[] }>('/api/admin/settings', { key, value }),
    /** The hidden fair-use ceilings, for an administrator only (the server's `plans/fair-use-admin.ts`). */
    ai: () => req<AdminAiPage>('/api/admin/ai'),
    /** Chooses the model of a provider (null: the environment's); saved only after the relay says the provider is configured and answers. */
    setAiModel: (provider: string, model: string | null) => put<AdminAiPage>('/api/admin/ai/model', { provider, model }),
    fetchAiPrices: () => post<AdminAiPage>('/api/admin/ai/prices/fetch', {}),
    applyAiPrice: (model: string) => post<AdminAiPage>('/api/admin/ai/prices/apply', { model }),
    setAiPrice: (model: string, input: number | null, output?: number) => put<AdminAiPage>('/api/admin/ai/prices', { model, input, ...(output === undefined ? {} : { output }) }),
    fairUse: () => req<{ sections: FairUseSection[] }>('/api/admin/fair-use'),
    setFairUse: (path: string, value: number | null) => put<{ sections: FairUseSection[] }>('/api/admin/fair-use', { path, value }),
    /** What each account with a subscription has (the plan, who bills it, its state and end), from Spine's own copy, and where the billing service's dashboard is. */
    subscriptions: (page = 1) => req<Paged & { dashboard: string | null; subscriptions: Array<{ /** The account's id, which the billing service names a customer by. */ account: string; email: string | null; plan: string; interval: string | null; provider: string | null; status: string; founding: boolean; until: string | null; ends: boolean }> }>(path`/api/admin/subscriptions?page=${page}`),
    accounts: (page = 1) => req<Paged & { pending: Array<{ id: string; email: string; created_at: string; email_confirmed: boolean }> }>(path`/api/admin/accounts?page=${page}`),
    approve: (id: string) => post<{ ok: boolean }>(path`/api/admin/accounts/${id}/approve`, {}),
    refuse: (id: string) => post<{ ok: boolean }>(path`/api/admin/accounts/${id}/refuse`, {}),
  },
  /** A person's requests for help, sealed on this device (`crypto/support.ts`); the server carries the bytes (SECURITY.md M-58). */
  support: {
    key: () => req<{ key: { id: string; public_key: string } | null }>('/api/support/key'),
    /** Says which share holds the records opened to the one who asked, and until when (T-174); `end` takes it away. */
    access: (id: string, link: string, until: string, by: string | null, ask: number) => post<{ ok: boolean }>(path`/api/support/requests/${id}/access`, { link, until, by, ask }),
    endAccess: (id: string) => del<{ ok: boolean }>(path`/api/support/requests/${id}/access`),
    /** Whether someone who answers is within their hours now, and if not when the next one starts. */
    hours: () => req<{ now: boolean; next: string | null }>('/api/support/hours'),
    requests: () => req<{ requests: SupportRequestRow[] }>('/api/support/requests'),
    open: (r: { id: string; key_id: string; wrapped_user: string; wrapped_support: string; context: string; body: string }) => post<{ ok: boolean; opened_at: string }>('/api/support/requests', r),
    write: (id: string, kind: SupportKind, body: string) => post<{ seq: number; at: string }>(path`/api/support/requests/${id}/messages`, { kind, body }),
    seen: (id: string) => post<{ ok: boolean }>(path`/api/support/requests/${id}/seen`, {}),
    remove: (id: string) => del<{ ok: boolean }>(path`/api/support/requests/${id}`),
  },
  /** The desk's model on this device (core's `chat/desk.ts`, the relay's `desk` task): a drafted reply, or an answer to the answerer's question. Nothing is kept or sent. */
  deskAssist: (body: { mode: 'draft' | 'ask' | 'translate'; person_language: string | null; answerer_language: string; conversation: Array<{ from: 'person' | 'support'; text: string; at: string }>; account: string[]; context: string[]; question?: string; draft?: string; text?: string; to?: string; names?: string }) =>
    post<{ answer: string | null; draft: string | null; read?: boolean; from?: string }>('/api/desk-assist', body),
  /** The desk: the requests and one person's whole thread, opened with the support key on this device. */
  desk: {
    requests: (state: 'waiting' | 'answered' | 'closed', page = 1) => req<Paged & { requests: DeskRequestRow[]; counts: { waiting: number; answered: number; oldest_waiting_at: string | null } }>(path`/api/desk/requests?state=${state}&page=${page}`),
    person: (userId: string) => req<{ person: { id: string; email: string; name: string | null; language: string | null; time_zone: string | null }; requests: DeskThreadRequest[] }>(path`/api/desk/people/${userId}`),
    write: (id: string, kind: SupportKind, body: string) => post<{ seq: number }>(path`/api/desk/requests/${id}/messages`, { kind, body }),
    close: (id: string) => post<{ ok: boolean }>(path`/api/desk/requests/${id}/close`, {}),
    reopen: (id: string) => post<{ ok: boolean }>(path`/api/desk/requests/${id}/reopen`, {}),
    key: () => req<DeskKeyView>('/api/desk/key'),
    makeKey: (k: { id: string; public_key: string; sealed: string; replacing: string | null }) => post<{ ok: boolean }>('/api/desk/key', k),
    receiver: (userId: string) => req<{ public_key: string }>(path`/api/desk/key/receiver/${userId}`),
    give: (userId: string, keyId: string, boxed: string) => post<{ ok: boolean }>('/api/desk/key/holders', { user_id: userId, key_id: keyId, boxed }),
    keep: (keyId: string, sealed: string) => post<{ ok: boolean }>('/api/desk/key/sealed', { key_id: keyId, sealed }),
  },
};
