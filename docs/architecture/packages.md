# Packages: what is reused beyond Spine

What Spine shares with other applications, how it is shared, and what stays inside. Each line is held by a rule of [../structure-rules.md](../structure-rules.md).

| Part | How it is shared | Why this and not another way |
|---|---|---|
| **Billing** (prices, the page to pay on, codes, invoices, e-Factura, withdrawals, the payment provider) | A service of its own, [Onorat](https://onorat.ro), called over HTTP through its released client (S15, S16; [../billing.md](../billing.md)) | One seller and one payment account stand behind every application, and what costs most to write and to keep right is what surrounds a payment. A service holds the providers' keys once, where no application's fault can reach them. |
| **The chat** | `@omn-edge/chat-kit`, a package installed from a release of its own repository (S17) | It is a screen, drawn in each application's page. |
| **Identity** (accounts, sign-in, sessions, second factors, passkeys, one-time tokens) | A folder inside Spine with one door, and not a package (S14) | What Spine's sign-in is for (the password makes the vault's key, a reset is proved against the vault, a device is let in by another) is not generic, and what is left is what a library or a provider already does. A second application decides it; until then the boundary is kept by a check. |
| **Admin** | Stays where it is | It has little data of its own (the staff roles, the operator's log and settings) and reads the accounts behind the same session. |

## The seam with billing

The service knows "a customer has a subscription to a product". Spine says what that product includes. The two meet in one function, `planStateOf` (`server/src/billing/subscription.ts`), which turns the product of a subscription into a plan. What follows from a purchase in Spine (a top-up's pages, an invitation's reward, its mails) is its reaction to the service's events (`server/src/billing/events.ts`).

| The billing service's | Spine's |
|---|---|
| The products' names, prices, currency and places, and whether each is on sale | What a plan includes and every limit (`core/src/billing/plans.ts`), and the products it looks for (`server/src/plans/products.ts`) |
| The buyer's details, consent, codes and card | The plans page, and the page after paying |
| The subscription, its renewals and its reminders | A copy of it (`plan_state`), which plans, seats, gates and the relay read |
| Invoices, credit notes, VAT, the tax authority | The account's list of them, and the mail that one is ready |
| Withdrawals: the page, the confirmation, the days, the refund | The button that opens the page, how many pages of a top-up were used, and taking back the rest |

A limit is never set from a form on either side: what a plan lets an account do is code, because a limit that a form can write is a limit that a typing error or a taken-over session can change.
