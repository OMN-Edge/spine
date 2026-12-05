/** The operator's side (the admin page) and the conversation with support, from both ends. */
import { appFetch } from '../core/client';
import { apiError, path, req, post, put, del } from './http';
import type { StaffJobs, StaffNotices, StaffPerson, AccountView, SupportKind, SupportRequestRow, DeskRequestRow, DeskThreadRequest, DeskKeyView, Paged, InvoiceVat, InvoiceSeller, OperatorSetting, AdminCode, AdminAiPage, FairUseSection, ArchivedInvoice, AdminChecklist, AdminDashboard, CatalogView } from './types';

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
    /** Who the invoices are made out by, whether this account may change it, and which provider numbers them (and Spine's series where it is Spine). */
    seller: () => req<{ seller: InvoiceSeller | null; issuer: string | null; series: string | null; can_edit: boolean }>('/api/admin/seller'),
    /** The invoices and credit notes of a month (`YYYY-MM`) or a quarter (`YYYY-Qn`) as a file for the accountant (the server's `routes/admin.ts`, `billing/invoicing/journal.ts`). */
    invoiceExport: async (period: string, format: 'csv' | 'pdf'): Promise<Blob> => {
      const res = await appFetch(path`/api/admin/invoices/export?period=${period}&format=${format}`);
      if (!res.ok) throw await apiError(res);
      return res.blob();
    },
    /** Whether the company is registered for VAT (the server's `billing/invoicing/vat.ts`). */
    vat: () => req<{ vat: InvoiceVat; /** Whether anyone has said either way: until then `vat` is only what is assumed. */ chosen: boolean; issuer: string | null; seller_has_vat_id: boolean; romania_rate: number; oss_available: boolean; can_edit: boolean }>('/api/admin/vat'),
    saveVat: (vat: InvoiceVat) => put<{ vat: InvoiceVat }>('/api/admin/vat', vat),
    saveSeller: (seller: InvoiceSeller) => put<{ seller: InvoiceSeller | null }>('/api/admin/seller', seller),
    setSetting: (key: string, value: number | null) => put<{ settings: OperatorSetting[] }>('/api/admin/settings', { key, value }),
    /** The hidden fair-use ceilings, for an administrator only (the server's `plans/fair-use-admin.ts`). */
    ai: () => req<AdminAiPage>('/api/admin/ai'),
    codes: () => req<{ codes: AdminCode[]; products: Array<'essential' | 'premium' | 'family' | 'page_topup'> }>('/api/admin/codes'),
    makeCode: (code: { code: string; percent_off: number; duration: 'once' | 'repeating' | 'forever'; months?: number | null; products: string[]; first_time_only: boolean; max_redemptions: number | null; expires_on: string | null }) =>
      post<{ code: AdminCode }>('/api/admin/codes', code),
    /** Ends the plans of the people using a code that is free for as long as a plan runs. */
    codeEnd: (id: string) => post<{ ended: number }>(path`/api/admin/codes/${id}/end`, {}),
    codeOff: (id: string) => post<{ ok: true }>(path`/api/admin/codes/${id}/off`, {}),
    /** Chooses the model of a provider (null: the environment's); saved only after the relay says the provider is configured and answers. */
    setAiModel: (provider: string, model: string | null) => put<AdminAiPage>('/api/admin/ai/model', { provider, model }),
    fetchAiPrices: () => post<AdminAiPage>('/api/admin/ai/prices/fetch', {}),
    applyAiPrice: (model: string) => post<AdminAiPage>('/api/admin/ai/prices/apply', { model }),
    setAiPrice: (model: string, input: number | null, output?: number) => put<AdminAiPage>('/api/admin/ai/prices', { model, input, ...(output === undefined ? {} : { output }) }),
    fairUse: () => req<{ sections: FairUseSection[] }>('/api/admin/fair-use'),
    setFairUse: (path: string, value: number | null) => put<{ sections: FairUseSection[] }>('/api/admin/fair-use', { path, value }),
    /** Every invoice and credit note that has a number, with its buyer (the server's `billing/invoicing/archive.ts`); each one's PDF is at `/api/admin/invoices/archive/:id/pdf`. */
    invoiceArchive: (look: { search: string; month: string; anaf: string; page: number }) => post<Paged & { months: string[]; invoices: ArchivedInvoice[] }>('/api/admin/invoices/find', look),
    /** The invoices the operator owes: how many in each state, the ones that stopped and why, and the EU consumer sales against the yearly threshold (the server's `billing/invoicing/`). */
    invoices: (page = 1) => req<Paged & {
      counts: Record<'pending' | 'issued' | 'done' | 'failed' | 'check', number>;
      stopped: Array<{ ref: string; state: 'failed' | 'check'; attempts: number; reason: string | null; invoice: string | null; at: string; can_retry: boolean }>;
      eu: { year: number; this_year: number; last_year: number; limit: number };
    }>(path`/api/admin/invoices?page=${page}`),
    /** Tries an invoice that stopped again, or settles it because it was made by hand. */
    mendInvoice: (ref: string, action: 'retry' | 'settle') => post<{ ok: boolean }>('/api/admin/invoices', { ref, action }),
    /** Spine's own e-Factura link (the server's `spine-anaf` package): whether ANAF has authorised it and until when, and the newest documents with ANAF's word on each. */
    efactura: () => req<{
      enabled: boolean; mode?: 'test' | 'prod'; series?: string; seller?: { name: string; cif: string } | null;
      authorised?: boolean; accessExpiresAt?: string | null; refreshExpiresAt?: string | null;
    }>('/api/admin/efactura').then(v => v as { enabled: false } | Required<Pick<typeof v, 'mode' | 'series' | 'seller' | 'authorised' | 'accessExpiresAt' | 'refreshExpiresAt'>> & { enabled: true }),
    /** Asks ANAF's own test service whether the token is accepted, with nothing sent to e-Factura. */
    testEfactura: () => post<{ ok: boolean; status: number | null; message: string; certificateSeen: boolean }>('/api/admin/efactura/test', {}),
    /** Where to send the browser to sign in with the certificate at ANAF. */
    authoriseEfactura: () => post<{ url: string }>('/api/admin/efactura/authorise', {}),
    /** The buyers who asked to withdraw from a purchase, and the operator's decision: pay back (all, or an amount) and end the plan, or decline with a reason. */
    withdrawals: (page = 1) => req<Paged & { requests: Array<{ id: string; email: string | null; plan: string | null; interval: string | null; requested_at: string; first_payment: string | null; used: { pages: number; questions: number; translated: number } | null; earlier_refunds: number; suggested: { refundMinor: number; keptMinor: number; currency: string; days: number; periodDays: number } | null }> }>(path`/api/admin/withdrawals?page=${page}`),
    /** What each account with a subscription has (the plan, who bills it, its state and end), for an administrator only. */
    subscriptions: (page = 1) => req<Paged & { subscriptions: Array<{ email: string | null; plan: string; interval: string | null; provider: string; status: string; founding: boolean; until: string | null; ends: boolean }> }>(path`/api/admin/subscriptions?page=${page}`),
    decideWithdrawal: (id: string, extra: { amount?: number } = {}) => post<{ ok: boolean }>('/api/admin/withdrawals', { id, action: 'refund', ...extra }),
    /** What is sold (the server's `billing/products.ts`): each product with its prices as versions, whether each has been sent to the payment provider, and the prices named in the environment that are not yet in it. */
    catalog: () => req<CatalogView>('/api/admin/catalog'),
    saveProduct: (id: string, patch: { name?: string; description?: string | null; on_sale?: boolean }) => put<{ ok: boolean }>(path`/api/admin/catalog/${id}`, patch),
    setPrice: (id: string, period: string, amountMinor: number) => put<{ ok: boolean; version: number }>(path`/api/admin/catalog/${id}/price`, { period, amount_minor: amountMinor }),
    publishCatalog: () => post<{ reports: Array<{ product: string; state: 'in_step' | 'published' | 'failed'; message: string | null }> }>('/api/admin/catalog/publish', {}),
    checkCatalog: () => post<{ differences: Array<{ product: string; period: string; currency: string; expectedMinor: number; foundMinor: number | null; message: string | null }> }>('/api/admin/catalog/check', {}),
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
