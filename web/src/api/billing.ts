/** The plan and paying for it, the accounts that share one, and the waitlist. */
import { path, req, post, put, del } from './http';
import type { Paged, Pricing, BillingView, CheckoutPreview, FamilyView } from './types';

export const billingApi = {
  billing: {
    pricing: () => req<Pricing>('/api/pricing'),
    get: () => req<BillingView>('/api/billing'),
    /** Where to send the person to pay: the provider's checkout, on a page of its own. */
    checkout: (interval: 'month' | 'year', plan: 'essential' | 'premium' | 'family' = 'premium', code?: string) => post<{ url: string }>('/api/billing/checkout', { interval, plan, ...(code ? { code } : {}) }),
    /** What the checkout page shows before paying: the price, a typed code and what it changes, what is paid today and at the next payment, and the billing details held. */
    checkoutPreview: (what: { plan: 'essential' | 'premium' | 'family'; interval: 'month' | 'year' } | { addon: 'page_topup' }, code?: string) =>
      req<CheckoutPreview>(`/api/billing/checkout?${new URLSearchParams({ ...('addon' in what ? { addon: what.addon } : { plan: what.plan, interval: what.interval }), ...(code ? { code } : {}) })}`),
    /** The billing details an invoice needs: whether a purchase asks for them (where the operator issues invoices), and what is held, read from the payment provider. */
    details: () => req<{ required: boolean; details: import('spine-core/billing/billing-details').BillingDetails | null }>('/api/billing/details'),
    saveDetails: (details: import('spine-core/billing/billing-details').BillingDetails) => put<{ ok: true }>('/api/billing/details', details),
    /** A request to withdraw from the purchase, which the operator decides. */
    withdraw: () => post<{ ok: boolean; requested_at: string }>('/api/billing/withdraw', {}),
    /** The account's invoices, and the address of one's PDF (asked for when it is pressed, since it does not last). */
    invoices: (page = 1, limit = 20) => req<{ invoices: Array<{ ref: string; number: string; at: string; credit_note: boolean; what?: string | null; total_minor?: number | null; currency?: string | null }> } & Paged>(path`/api/billing/invoices?page=${page}&limit=${limit}`),
    invoicePdf: (ref: string) => post<{ url: string }>('/api/billing/invoices/pdf', { ref }),
    /** The thing bought once: 100 more pages. */
    addon: (addon: 'page_topup', code?: string) => post<{ url: string }>('/api/billing/checkout', { addon, ...(code ? { code } : {}) }),
    /** What changing the subscription to a higher plan, or to yearly, costs now (for what is left of the period) and renews at. `at` goes back with the change. */
    previewChange: (plan: 'essential' | 'premium' | 'family', interval: 'month' | 'year') =>
      req<{ plan: string; interval: string; at: number; from: { plan: string; interval: string }; due_now: { minor: number; currency: string }; renews: { minor: number; currency: string; at: string | null }; founding_lost: boolean }>(path`/api/billing/change?plan=${plan}&interval=${interval}`),
    /** Makes the change, charged now to the saved card: done, or the provider's page where the payment is confirmed (nothing changes until it is). */
    change: (plan: 'essential' | 'premium' | 'family', interval: 'month' | 'year', at: number) =>
      post<{ changed: true; plan: string; interval: string } | { changed: false; confirm_url: string }>('/api/billing/change', { plan, interval, at }),
    /** The provider's page for the subscription: its overview, or straight to cancelling or to the card. */
    portal: (action?: 'cancel' | 'payment_method') => post<{ url: string }>('/api/billing/portal', action ? { action } : {}),
    retry: () => post<{ status: 'paid' } | { status: 'declined'; reason: string | null } | { status: 'confirm'; url: string } | { status: 'nothing' }>('/api/billing/retry', {}),
  },
  family: {
    get: () => req<FamilyView>('/api/family'),
    invite: () => post<{ id: string; secret: string; expires_at: string }>('/api/family/invites', {}),
    cancelInvite: (id: string) => del<{ ok: true }>(path`/api/family/invites/${id}`),
    remove: (memberId: string) => del<{ ok: true }>(path`/api/family/members/${memberId}`),
    preview: (id: string, secret: string) => post<{ organizer_email: string; organizer_name?: string | null; expires_at: string; cooldown_days: number }>('/api/family/preview', { id, secret }),
    join: (id: string, secret: string) => post<{ ok: true }>('/api/family/join', { id, secret }),
    leave: () => post<{ ok: true }>('/api/family/leave', {}),
  },
  /** Asking to be told when Spine opens. The answer is the same whether or not the address was already there. */
  waitlist: (email: string, source?: string) => post<{ ok: boolean }>('/api/waitlist', { email, source }),
};
