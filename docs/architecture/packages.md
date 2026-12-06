# Packages: what is reused beyond Spine

Spine's accounts, billing and invoicing are wanted by other applications, and the ANAF link by other companies. This page says what is a package, what stays in Spine, what each may import, and in what order they are made. It is a design, and each step in the last section says what is built; a name in backticks is in the repository, and what is not yet built is named in words.

## What is reused, and how

| Part | How | Why this and not the other |
|---|---|---|
| **ANAF** (the OAuth link, e-Factura, later the company lookup and e-Transport) | A workspace package with one door now, and later a service that runs it | It is the one part that is sold to others: it has no user, vault or plan in it, and a company's invoices are its own business. |
| **Billing** (providers, the events, subscriptions, withdrawals, the invoicing queue, the product catalog) | A package that an application embeds; its tables are the application's, reached through the store interface the package defines (`BillingStore`) | The same business stands behind every application (one seller, one payment account), and the part that costs most to write is what surrounds the checkout, not the checkout. |
| **Identity** (accounts, sign-in, sessions, second factors, passkeys, one-time tokens) | A folder inside Spine with one door, and not a package | What Spine's sign-in is for (the password makes the vault's key, a reset is proved against the vault, a device is let in by another) is not generic, and what is left is what a library or a provider already does. A second application decides it; until then the boundary is kept by a check. |
| **Admin** | Stays where it is | It has little data of its own (the staff roles, the operator's log and settings): it reads the accounts and billing stores behind the same session. A host of its own would need a second sign-in and a copy of the data. Its routes become a thin layer over the two packages' reads. |

## Two ways to be paid, and only one of them uses the invoicing

The payment provider is Stripe, and the operator is the seller: the operator owns the VAT and issues the invoice, through the invoicing queue and an issuer (Spine's own e-Factura code or Billyou). The adapter sits behind an interface (`BillingProvider` in `billing/service/src/plugins/payments/provider.ts`), so billing names Stripe only in `plugins/` (`plugins/payments/index.ts` picks the adapter). The neutral layer is the event (`ProviderEvent`), which a provider's adapter turns its messages into. Paddle, a merchant of record that would have been the seller and sent its own invoices, was an adapter once and was removed before launch: it did not fit an operator who invoices through ANAF.

## Where each file of billing goes

Billing is two kinds of code, the service (`billing/service/src/`, with the client `billing/client/src/`) and Spine's own (`server/src/plans/`, `server/src/billing/`), and the seam between them is the client and its events (docs/billing-service.md).

| Generic (the billing package) | Spine's own (stays with the application) |
|---|---|
| `provider.ts` and `providers/` (the `BillingProvider` interface and Stripe; the provider's settings are read by Spine's `billing/service/src/settings.ts` and passed in) | `core/src/billing/plans.ts` (`entitlementsOf`: what each plan includes, and the one place a limit is written) |
| `events.ts` (`applyProviderEvent`: who a message is for, whether it is news, the row it leaves, the second subscription, a capped offer's places), which asks a `PlanMapping` what a price is for | `spinePlans` (`server/src/plans/mapping.ts`: what Spine's prices are for), `seat.ts` (the family seats, `standingOf`), `entitlements.ts` (vault bytes and live shares) |
| `withdrawal-share.ts` (the mail about a withdrawal, `withdrawal-mail.ts`, and the withdrawal routes are Spine's) | the meters and what they allow: `gate.ts`, `budget.ts`, `cost.ts`, `fair-use.ts`, `fair-use-admin.ts`, `carry.ts`, `window.ts`, `watch.ts`, `totals.ts`, `links.ts`, `addons.ts`, `invitations.ts` |
| `invoicing/` (the queue, the issuers, `bnr.ts`, the threshold and the alert) | the plan's words on the account page and the pricing page |
| `products.ts` (the product catalog and its sync) | `billing/service/src/domain/prices.ts` (reads from the provider the prices the catalog has on sale, for the pricing page) |

The generic part knows "a customer has a subscription to a product". The application says what that product includes. The one place the two meet is the function that turns the products of a subscription's prices into a plan: the `PlanMapping` in the application's profile (`AppProfile`, `billing/service/src/context.ts`). What follows from a purchase in the application (a founding place, an invitation's reward, a top-up's pages, its mails) is its reaction to billing's events (`server/src/billing/events.ts`).

## The product catalog

Before the catalog, the provider's dashboard was the source of truth: the operator created prices there and named their ids in the environment. Today the catalog is the one place prices are set, and `loadPrices` in `billing/service/src/domain/prices.ts` reads each price it has on sale back from the provider (amount, currency, interval) with `readPrice`. The pricing page's prices (`Prices` in that file) have Spine's slots (Essential, Premium, founding, family, the page top-up); the catalog itself takes whatever products an application declares.

The package keeps its own catalog and the provider's objects become a mirror of it.

- **What a product is.** The application declares its products in code as templates (`ProductTemplate`): the periods each is sold in (a month and a year for a subscription, `year` alone for the founding price, `once` for the page top-up), the currencies, and whether it is required. The application also says what the product's entitlement means. A new product needs no new code in the package.
- **What an administrator edits.** Only what is commercial: the name and description, whether it is on sale, and the amount of each price in the one currency the application names (euros for Spine); the periods are the template's. What a plan lets an account do (pages, seats, features) is the application's code and is not edited from a page, because a limit that a form can write is a limit that a typing error or a taken-over session can change.
- **A price is a version.** A provider's price cannot be changed, so a new amount is a new version, and an existing subscriber stays on the version they bought. Moving them is a separate, explicit action, and it needs the notice that consumer law asks for before it is offered. Nothing is deleted: a product or a price is archived, so an old subscription and its invoices still say what was sold.
- **Publishing.** A saved amount is a new version that waits, marked as not sent, beside the earlier amounts, until it is published. Publishing sends it to the provider by an idempotent sync that finds the object by its lookup key and makes it when it is missing, and records the provider's id. The page then shows each product's state: in step, failed, or different from what the provider holds, found by the read that `readPrice` already makes.
- **Checkout and events do not change.** `createCheckout` takes a price id, and the events carry price ids; the id now comes from the catalog (`offerOf` in `server/src/plans/products.ts`), not from the environment.

## The invoicing port

`InvoiceIssuer` (`billing/service/src/plugins/invoicing/issuer.ts`) takes an `InvoiceDraft` and returns an `IssuedInvoice`, and the queue calls nothing else. It has two implementations behind the same interface: the one that runs the e-Factura code in the process (Spine on its own host, a single application), and Billyou's, an invoicing service called over HTTP; one that calls an ANAF service is not built. Billing does not know which it has. The call to an ANAF service, once one is built, is:

- **Repeat-safe** on the tenant and the payment reference: the queue asks again until an answer, and a payment is numbered once.
- **Asynchronous in what ANAF decides:** the number and the XML come at once, ANAF's decision later, by a status message to the application and by a read.
- **The same for a credit note**, with a link to the invoice it reverses.

## The ANAF service

A **tenant** is a seller company: its ANAF authorisation (sealed), its seller's details, its series and its counter. The applications of one company share one tenant, which is also what keeps two applications from each numbering their invoices from one. The package is organised around the OAuth layer that every ANAF API needs (authorisation, the tokens and their refresh, the sealing, the rate limit, the connection test), with one client for each API on it: e-Factura first, then the public company lookup, then e-Transport and what else ANAF offers through the same authorisation (what is not read from ANAF's own documentation is not promised). The service adds API keys, its own database and the status messages. Whether one ANAF client can act for many companies is not yet answered by ANAF, and the service is not built before it is.

## What stays out of the first version

- VAT computed from the buyer's tax number: the application computes the VAT from the buyer's country and the company's registration and gives it to the queue, which sets it on each `InvoiceDraft` line.
- A hosted billing service: the package comes first, and a hosted one would be the same code behind HTTP.
- A payment processor beyond Stripe, until a customer needs one.

## Rules each package keeps

- A package imports nothing from Spine's server, web or core, and Spine reaches it by its name, never by path. What a package needs from storage is an interface it defines, and Spine's store satisfies it.
- A package reads no environment variable: the application passes its settings.
- A package creates no table: its tables are in the application's schema, and it reaches them through the store interface it defines.
- Spine's identity code is reached only through its one door, and no file outside it imports one of its files.
- A change to what a package stores that is not a new defaulted column needs numbered, repeatable migrations before an application with data other than Spine's uses it; until then the rule that applies to Spine's own tables applies.

## Order, and what is built

1. This page.
2. Identity gets its one door and the check that holds it.
3. The ANAF link was the workspace package `spine-anaf`; it is now the tax plugin of the billing service (`billing/service/src/plugins/tax/anaf/`): the e-Factura code with its own error, its own invoice types and the store it asks for, reached through `billing/service/src/plugins/invoicing/own.ts`, which gives it the National Bank's rate and turns its error into the queue's.
4. Billing is a service of its own (docs/billing-service.md, step 1 built 2026-12-06): `billing/service` (`billing-service`: the domain, the plugins, one function per call of the app API and the admin API, the jobs) and `billing/client` (`billing-client`: the types, the events, `verifyEvent`, the `BillingClient` interface). It imports nothing of Spine's (S15). Every operation takes an explicit context (`BillingContext`: its store port, its settings, the app's profile, the log, the operator's alert and where events go). Spine reaches it only through the client (S16): `server/src/billing/` holds the client (billing in this process for now, over Spine's own store through `store.ts`), Spine's settings, its reactions to billing's events, and its copy of each account's subscription that the plans read. Spine's plan files (the meters, the seats, the limits the routes ask, the top-up and the invitation bonus, the plan mails) are in `server/src/plans/`.
5. The catalog (`billing/service/src/domain/products.ts`, the tables `catalog_products`, `catalog_prices` and `catalog_links`), its sync to Stripe and its admin page (`/admin/billing/products`) take the place of the prices in the environment. The application declares its products as templates (`server/src/plans/products.ts` is Spine's), an administrator edits the commercial part, and a price that has been sent is what the pricing page and the checkout read. No setting names a price id: a catalog with nothing sent sells nothing, and `billing/service/src/settings.ts` names only the provider's key and secret.
6. The ANAF service and the remote issuer, once ANAF has answered.

Steps built are recorded in [../structure-rules.md](../structure-rules.md), where each rule that a check holds is listed.
