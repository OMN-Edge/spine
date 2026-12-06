# The billing service

Billing is a service of its own, sold to other businesses as well as used by Spine. Spine is one of its apps: it knows products, subscriptions, payments and invoices through one client, and nothing of the payment, invoicing or tax providers behind them. This page is the contract both sides are built against. The plan it comes from, with the owner's decisions of 2026-12-06, is in the reviewer's workspace (`.workspace/billing-service/PLAN.md`).

## Where it lives

```
billing/                     everything of billing; imports nothing of Spine (a test holds it), moves to its own repository as it is
├── service/                 `billing-service`: the domain, the plugins, the HTTP API, the jobs, its Postgres store
│   └── src/
│       ├── domain/          accounts, companies, apps, customers, products and prices, codes, subscriptions, payments, invoices, withdrawals
│       ├── plugins/         one folder per kind, one file per provider, one registry per kind (the only place a provider is named)
│       │   ├── payments/    stripe
│       │   ├── invoicing/   own (numbering in the company's series), billyou
│       │   └── tax/         anaf (e-Factura; was packages/anaf), none
│       ├── store/           Postgres (PGlite in tests), every row carries `account_id` and, below it, `company_id` / `app_id`
│       ├── api/             the app API, the admin API, the providers' webhooks
│       ├── jobs/            the outbox, the invoice queue, ANAF polling, subscription confirmation, thresholds (each row leased)
│       └── main.ts          `node dist/main.js`: one process serves the API and, with BILLING_JOBS=on, runs the jobs
└── client/                  `billing-client`: the types, the HTTP client, the signature check of an event; what an app depends on
```

Spine depends on `billing-client` alone (`server/src/billing/` keeps only its side: the client's settings, the events it reacts to, and its copy of each account's subscription). That copy is Spine's own table, `plan_state`, which its plans, seats, gates and relay read: written from every `subscription.changed` (a word billing gave later replaces an earlier one, never the other way, so an event repeated or late changes nothing), filled once at start-up from the admin list of subscriptions for an account that has none (`fill.ts`), and holding Spine's mark of a founding place taken and the day of an open withdrawal (noted when Spine asks, cleared by `withdrawal.decided`). Spine reads none of billing's tables; while billing runs in Spine's process only `server/src/billing/store.ts` hands them to billing.

## The model

```
Account                        a business that uses billing (signs up; the first is the operator of Spine)
├── Members                    later (step 4); today the operator's admin key
├── Companies                  the sellers: legal data, VAT registration, invoice series
│   └── Connections            per company, credentials sealed with BILLING_SECRET_KEY:
│       payment (stripe) · invoicing (own | billyou) · tax (anaf | none)
└── Apps                       each sold by one company: API key (hashed), webhook URL and secret, name
    ├── Products → Prices      versioned; published to the company's payment connection
    ├── Codes                  discounts (held by the payment connection until step 3)
    └── Customers              the app's own reference (Spine's user id), billing details
        └── Subscriptions → Payments → Invoices / Credit notes → Tax documents
            Withdrawals (the EU 14-day right) on a subscription
```

The rule Billyou taught: **billing always holds an invoice's content**; a provider acts on it (charges, numbers, sends, refunds) and owns none of it.

## Plugins

Each kind is a strategy interface; a provider is one class behind it, one entry in the kind's registry and the schema of its settings. Every provider of a kind passes the same contract suite (`plugins/<kind>/contract.ts`), and `containment.test.ts` fails where anything outside `plugins/` names a provider or compares a provider id. The registries are `INVOICING` (`plugins/invoicing/index.ts`) and `PAYMENTS` (`plugins/payments/index.ts`). Invoicing's suite is written: an invoice issued once for a payment however often it is asked, a credit note for the whole, for part of it once per refund, and from billing's copy of an invoice another plugin numbered, the PDF's address, the tax authority's codes (0 deciding, 1 accepted, 2 refused, 3 sent with no answer, -1 not to be sent), and an answer lost on the way back never taken for success; what a plugin cannot do it declares (`reversesPart`, `reversesFromCopy`) and must refuse cleanly. It runs against the company's own numbering with a scripted ANAF and against Billyou with a scripted API (`__tests__/invoicing-contract.test.ts`); payments has one provider and no suite yet.

| Kind | Interface | Providers |
|---|---|---|
| Payments | checkout, the provider's messages, sale, buyer, refund, plan change, catalog, codes, the customer's page | stripe |
| Invoicing | issue, reverse (whole or part, from the original's content), PDF, send to the tax authority | own (all of it), billyou (no part, no copy of another's invoice) |
| Tax authority | send, ask, the signed answer, authorise | anaf, none |

## The app API

Authenticated with the app's key (`Authorization: Bearer <key>`); every call is for that app's customers only. JSON; amounts in minor units with their currency.

| Call | What |
|---|---|
| `GET /v1/prices` | The products on sale with their prices, as the pricing page shows them |
| `GET /v1/customers/:ref` | The customer: billing details, subscription (plan, status, interval, period end, cancel scheduled, started, founding), open withdrawal, first payment |
| `PUT /v1/customers/:ref/details` | Save the billing details |
| `POST /v1/customers/:ref/checkout` | `{ price, code?, addon? }` → `{ url }` |
| `POST /v1/customers/:ref/change/preview`, `POST /v1/customers/:ref/change` | Change plan: what is owed, then do it |
| `POST /v1/customers/:ref/retry` | Pay a failed payment again |
| `POST /v1/customers/:ref/portal` | `{ action }` → `{ url }` (card, cancel) |
| `POST /v1/customers/:ref/withdrawal` | Ask to withdraw (the EU right) |
| `GET /v1/customers/:ref/invoices`, `GET /v1/customers/:ref/invoices/:id/pdf` | The customer's invoices and credit notes, and one's PDF |
| `POST /v1/customers/:ref/subscription/end` | End it now (a withdrawn plan) |
| `PUT /v1/customers/:ref/grant`, `DELETE /v1/customers/:ref/grant` | A plan the operator gives without payment |

The admin API (`/v1/admin/...`, the operator's key) serves the operator's pages: the catalog and its publishing, codes, invoices (stopped ones, retry, settle, the archive, PDFs, ANAF's ZIP), the accountant's summary, the seller and VAT, the ANAF authorisation, withdrawals (refund, decide), subscriptions, the checklist's numbers.

## Events to the app

Billing tells the app what happened by `POST` to the app's webhook URL, signed (`Billing-Signature: t=<unix>,v1=<HMAC-SHA256 of "t.body" with the app's secret>`), from an outbox: retried with back-off until the app answers 2xx, each with an `id` the app uses to ignore a repeat.

| Event | Data |
|---|---|
| `subscription.changed` | The customer's subscription as `GET /v1/customers/:ref` gives it, and what changed (`started`, `renewed`, `plan_changed`, `payment_failed`, `paused`, `resumed`, `ended`); `at` is when billing changed it, which an app keeping a copy orders words by |
| `payment.succeeded` | Customer, amount, what was bought (a plan or an add-on and its quantity) |
| `payment.refunded` | Customer, amount, what it was for |
| `invoice.made` | Customer, number, credit or not, what for, total, currency |
| `withdrawal.decided` | Customer, refunded amount, currency |

The app reacts: Spine updates its copy of the subscription (what its plans, seats and gates read), grants or takes back top-up pages, rewards an invitation, and sends its own mails in the person's language. Billing sends no mail to an app's customers yet.

## Settings

Billing: `DATABASE_URL`, `BILLING_SECRET_KEY` (seals connections' credentials), `BILLING_ADMIN_KEY`, `BILLING_PUBLIC_URL`, `BILLING_JOBS`. Everything about a company or an app is in its database, set through the admin API or `npm run cli -w billing-service`.

Spine: `SPINE_BILLING=on`, `SPINE_BILLING_URL`, `SPINE_BILLING_KEY` (the app key), `SPINE_BILLING_ADMIN_KEY` (for the operator's pages, until billing has its own), `SPINE_BILLING_EVENT_SECRET`. No provider's setting.
