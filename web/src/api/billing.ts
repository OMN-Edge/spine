/** The plan and paying for it, the accounts that share one, and the waitlist. */
import { path, req, post, put, del } from './http';
import type { Paged, Pricing, BillingView, FamilyView, Purchase } from './types';

export const billingApi = {
  billing: {
    pricing: () => req<Pricing>('/api/pricing'),
    /** `paid`: for the page a buyer comes back to, where the billing service asks the payment provider rather than answer from what it was last told. */
    get: ({ paid = false } = {}) => req<BillingView>(paid ? '/api/billing?paid=1' : '/api/billing'),
    /** Where to send the person to pay: the billing service's payment page. */
    checkout: (what: Purchase) => post<{ url: string }>('/api/billing/checkout', what),
    /** The billing service's page to withdraw from a purchase on (a plan, or a top-up), good for an hour and for this account alone. */
    withdrawalPage: () => post<{ url: string }>('/api/billing/withdrawal/page', {}),
    /** The account's invoices, and the address of one's PDF (asked for when it is pressed, since it does not last). */
    invoices: (page = 1, limit = 20) => req<{ invoices: Array<{ ref: string; number: string; at: string; credit_note: boolean; what?: string | null; total_minor?: number | null; currency?: string | null }> } & Paged>(path`/api/billing/invoices?page=${page}&limit=${limit}`),
    invoicePdf: (ref: string) => post<{ url: string }>('/api/billing/invoices/pdf', { ref }),
    /** What changing the subscription to a higher plan, or to yearly, costs now (for what is left of the period) and renews at. `at` goes back with the change. */
    previewChange: (plan: 'essential' | 'premium' | 'family', interval: 'month' | 'year') =>
      req<{ plan: string; interval: string; at: number; from: { plan: string; interval: string }; due_now: { minor: number; currency: string }; renews: { minor: number; currency: string; at: string | null }; founding_lost: boolean }>(path`/api/billing/change?plan=${plan}&interval=${interval}`),
    /** Makes the change, charged now to the saved card: done, or the provider's page where the payment is confirmed (nothing changes until it is). */
    change: (plan: 'essential' | 'premium' | 'family', interval: 'month' | 'year', at: number) =>
      post<{ changed: true; plan: string; interval: string } | { changed: false; confirm_url: string }>('/api/billing/change', { plan, interval, at }),
    /** The page where the card is changed, at the payment provider. */
    portal: () => post<{ url: string }>('/api/billing/portal', {}),
    /** Whether the plan renews at the end of what is paid: `false` stops it there, `true` sets it to renew again until then. */
    renewal: (renews: boolean) => put<{ renews: boolean; ends_at: string | null }>('/api/billing/renewal', { renews }),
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
