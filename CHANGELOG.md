# Changelog

1.0.0 is a public preview. From here the numbers mean: the last one, fixes; the middle one, something new; the first one, something to do for whoever runs an instance. An existing database gets new tables and columns by itself at the start; a change that needs more ([docs/design-decisions.md](docs/design-decisions.md#records-and-the-store), "Schema changes") is a new first number. Releases are tags `vX.Y.Z` that match `web/package.json` ([docs/releasing.md](docs/releasing.md)). One line per change a person running or using Spine would notice; the commits say the rest.

## Unreleased

- **Everyone is asked to agree again** at their next sign-in: the privacy notice now says what a clinic's app is given and what Spine keeps for the key to a patient's copies, what a clinic's app is told of the people who work at its clinics, and that an address the operator lets in before its owner asks is kept up to 90 days (`HEALTH_CONSENT_VERSION` is 2026-12-19).
- "Check the values read with low confidence" could open an empty list: it counted the results read with low confidence (a lab value, a vital) but listed only the other values. The results are listed too now, with Keep and Save as the others.

## 1.0.0

### Breaking changes, for whoever runs an instance

- **Settings renamed.** A server that still has an old name does not start, and its message gives the new one: `SPINE_INVOICING` is `SPINE_INVOICING_PROVIDER`, `SPINE_INVOICING_EFACTURA` is `SPINE_EFACTURA`, `SPINE_EFACTURA_SERIES` is `SPINE_INVOICING_SERIES`, and (with billing on) `SPINE_BILLING_PROVIDER` is `SPINE_PAYMENT_PROVIDER`.
- **With `SPINE_BILLING=on` every payment is invoiced.** `SPINE_INVOICING_PROVIDER` says who numbers the invoices: `spine` (the default, which needs `SPINE_DOMAIN`) or `billyou`. `none` and `efactura` are refused, and so is the setting itself with billing off.
- **A live Stripe key needs `SPINE_EFACTURA=on`,** or the server does not start. With `billyou`, leave `SPINE_INVOICING_SERIES` out: the service has its own series.
- **The `SPINE_STRIPE_PRICE_*` settings are no longer read.** Prices are set on the admin page (Billing › Products and prices) and published to Stripe from there; until then nothing is on sale. The Import button is gone.
- **SPINE_MARKETING_EMAILS is no longer read.** Give those people the marketing job on the admin page (The service › People). A job works only while the person has two-step sign-in on.
- **Stripe needs more from you.** The restricted key needs more permissions (subscriptions, refunds, invoices, products and prices, coupons and promotion codes, all to write), the webhook needs `checkout.session.async_payment_succeeded`, and a failed payment should pause the subscription. [docs/billing.md](docs/billing.md) has the list, and which of Stripe's own mails to turn off.
- **On Cloud Run,** give the server the relay's `SPINE_LLM_MODEL`, and with plans on give the hourly job Stripe's two secrets. The files in `deploy/cloud-run/` show both.
- **Everyone is asked to agree again** at their next sign-in: the privacy notice and the terms changed (`HEALTH_CONSENT_VERSION` and `TERMS_VERSION` are 2026-12-03).
- **A fair-use file** that sets messages, translatedPages or readingMultiple under `monthly` has them ignored, with a warning in the log. `baseEuros` and `euroPerPage` take their place (The service › Limits, on the admin page, sets them too).
- The database needs nothing from you: new tables and columns are added to an existing one at the first start.
- **The billing code moved** from `packages/anaf` and `packages/billing` (`spine-anaf`, `spine-billing`) to `billing/service` and `billing/client` (`billing-service`, `billing-client`). Nothing to do for an image or `install.sh`; a build of your own copies the new folders. No setting changed.

### For people who use Spine

**Adding documents**

- Long documents are read to the end, in parts, including sheets of a hundred results or more. One that cannot be read says so and can be read again by hand, instead of waiting for good.
- Reading a large upload no longer makes a phone's browser close the page and start over. Files are read one at a time, and all of a zip's files are saved first; a bar says when Spine can be closed. They are then read the next time Spine is open, on any device, and never by two devices at once.
- An upload of fewer than six pages is read without asking you to check how its pages were grouped. For a longer one, the grouping page asks one question, and "Sort automatically" proposes a grouping for mixed pages.
- On the grouping page, pages sit two to a row on a phone and can be dragged to any document: the page scrolls at the edge of the screen, a page takes the place of the one it is dropped on, and it can be dragged back. A turned page is shown turned.
- The assistant merges any number of documents of an upload when you name their numbers, and sorting pages that you ask it for is shown on the upload's page, where you choose what to apply.
- A page counts once against your plan for each upload, however many times Spine has to try. Asking for it to be read again, or deleting a file and adding it again, counts.
- A file you already have is named as skipped.
- Tags and doctors you set on a document stay when it is read again.
- Fixed: a document split before its grouping was confirmed lost its second half; highlights were in the wrong place on a page that had been turned; a signature could be filed on the wrong document after pages were moved; a restored export forgot which pages had been turned.

**Finding and following**

- Search finds a document by the words of its translation too, tries the start of a word, and offers documents close in meaning when no document has your words.
- Lists show titles and summaries in your language on every plan but the free one.
- Documents are narrowed with buttons, on your timeline and on a shared link: consultations by specialty, and investigations (which were called imaging) to the ECGs, ultrasounds, X-rays, CTs, MRIs and endoscopies.
- The assistant on a shared link is the same on a phone as your own: a round button, a panel that fits above the keyboard, and a page that stays still behind it.
- Fixed: some names and titles stayed untranslated because the AI model now and then answers with nothing; it is asked again.
- A document held twice (scanned again) is no longer suggested as related to itself, though its two readings are titled a little differently.
- Trends joins a test that was named two ways by itself when that is certain, and asks when it is not. A join can be undone with "Separate".
- The assistant helps with using Spine on every plan, on every page, and "Show me" marks the button it names.
- An answer takes the time it needs, and a connection lost on the way is tried again. The buttons the assistant prepares stay in the conversation until you use them or load the page again.
- "Write to a person", under the assistant, sends a question to the people who run Spine. It is sealed on your device, and the answer comes back in the same place. If they need to see your records, you can allow it for 24 hours and stop it at any time.
- A document in another language than the screens no longer jumps when its review is closed: the translation came back a moment later and moved the page, the Review button too, so a press could land on the text instead.
- A document in another language than the screens was drawn in its own language and replaced by the translation a moment later. When the translation is kept on the device it is drawn at once.

**Sharing and the emergency card**

- A new link is made in three short questions. Its address, and a page to print with a code, stay with the link while it works.
- Documents can be looked at before they are added to a link, and the page made for a link's reader opens it when pressed. A link made in another language is translated to the end even if you look at another app meanwhile.
- A link can include your health summary (allergies, conditions, medicines, blood type, notes). It follows your profile; a link made before keeps the lists it had.
- The pages a link's reader sees are in Italian and Spanish too. Your own words (notes, tags, the names of episodes) are translated with the documents.
- You can let a reader download a document's pages, and download your own documents as PDF.
- The emergency card's second language can be any of those documents are translated into, and you can make a picture of the card for your phone's lock screen. It takes your name and birth date from your profile, where they are written once.
- The emergency card is made as a PDF on your device, at the right size to print at home or at a print shop.
- A link's tab that a phone put away and brought back no longer says the link is damaged: it says to open the link again from the message it came in, and tapping the link again opens it in that same tab.

**People and family**

- Each person has a page of their own under People: who can open their records, letting someone in, their name and birth date. A person other than yourself can be deleted there, with everything kept for them, after you type their name; the only person of an account cannot.
- An invitation says whose records it is for and who sends it. Leaving records shared with you, and ending someone's access, ask first.
- What someone you let in reads into a person's records counts against your plan, not theirs. A share link they make of those records can be ended by you, and ends with their access.
- Taking over the records you were kept at eighteen could end on the list of people, without the line that says they are yours now and what happens to who kept them: a slower phone drew the page again at the records' old address first. It now opens their page and says it.
- A person just added could be gone again for a moment: opening them straight away went back to the list of people, the name of the person open could leave the header, and a person just deleted could come back to the list. The list was read again from the vault while the person was being added, and that older reading replaced it.

**Plans and paying**

- Essential reads 10 pages a month, not 5; what you do not use is kept, up to 30. The page top-up is 100 pages, not 250, and what is left of it when a plan ends can still be used on the free plan.
- Buying is in the app: the plans, a checkout that shows the order, a discount code if you have one, and a page that confirms the payment. The card is still entered on Stripe's page.
- A code that makes a plan free for as long as it runs asks for no card.
- You can move to a higher plan, or from monthly to yearly, at once, and pay only the difference for the rest of the period.
- A failed payment says which day the plan stops, and can be tried again from the account page. Withdrawing from a purchase counts its fourteen days from the day that plan was bought.
- The billing details no longer ask for a company's tax number: Spine is sold to people.
- The reward for inviting someone arrives two weeks after they buy a plan, if they keep it.

**The rest**

- Spine has a new look, light and dark. The public pages are shorter, and the assistant and the menu work better on a phone.
- Buttons are one set everywhere: filled for the one thing a screen is for, outlined for the rest, red only for the step that confirms a deletion, in three sizes.
- The Romanian, French and German screens were read through and reworded where they sounded translated.
- Mail is in the same look, gives dates and times on your clock, and greets you by name once you have given one. A mail about using Spine has a link that stops them.
- Adding a passkey tells you whether it can also open your records. One kept by a password manager often cannot.
- Start over erases your records and keeps your account as it is: the password, the recovery kit, the passkeys and the plan.
- Sample records are no longer added to your account: the demo opens in a tab of its own. An account that has them can still remove them.
- A change made on another device while this one was in the middle of a request was fetched and then dropped: it reached this device only when the app was opened again, and the page did not say the records had changed. It now waits and is taken in at the next save, a few seconds later, with the notice.

### For whoever runs an instance

- The admin page is arranged by job: support, billing, marketing and the service. You give a job to a person, and each sees only its pages. It opens on what is waiting for you, and "Before you sell" lists the setup steps that are left. The old addresses lead to the new ones.
- There is a support desk for the requests people write. What they say is sealed to the people you give the support job and its key; the server cannot read it. A person can let the one who answers read their records for a day.
- The AI model is chosen on the admin page, with no restart, and saved only after the relay has tried it. Providers' price pages are read once a day, and a changed price is proposed, never applied by itself. People no longer choose a model when they read a page again.
- What an account's AI use costs is now counted from the provider's own count of tokens, calls that fail included. One hidden monthly ceiling in euros, which grows with the pages an account may read, replaces the separate ones by the month. With plans on, an account has no daily limit on calls; a share link and the demo keep theirs.
- `SPINE_AI_CEILING_EUR` pauses new sign-ups when the month's AI cost reaches it (open registration, with plans on).
- `SPINE_GROUPING_CHECK_FROM` sets from how many pages an upload waits for its grouping to be checked (6).
- `SPINE_LLM_MAX_TOKENS_EXTRACTION` is now 65536 by default and `SPINE_LLM_MAX_TOKENS_PAGE` 32768. If you set lower ones, long sheets may be cut off.
- `SPINE_RELAY_RECEIPT_KEY` (the relay) and `SPINE_RECEIPT_KEYS` (the server) let a translation made for a link's reader be kept. `install.sh -e` writes them for a new `relay.env`; for an existing one, `npm run cli -w spine-server -- receipt-key` makes the pair. Without them, such a translation is not kept.
- A code that makes a plan free for as long as it runs can be ended for the people using it.
- Discount codes are made on the admin page and held at Stripe. An invoice is for what was paid, and a refund of part of a payment gets a credit note of that part (with Spine's own invoices).
- Billing › Invoices lists every invoice and credit note with its buyer, its total, ANAF's answer and its PDF, and finds one by number, buyer or month.
- Beside the PDF of an invoice ANAF accepted, "ZIP" downloads the signed copy ANAF gave (ANAF keeps it for 60 days); an accepted invoice reads "Validată de ANAF".
- Billing is a part of its own (`docs/billing-service.md`): Spine reaches it through one client and reacts to what it says, and keeps its own copy of each account's plan (`plan_state`, made and filled from billing at the first start). The services that number invoices are plugins that pass one set of tests; a refund of an invoice numbered by a service the settings no longer name stops on Billing › Invoices with the reason, instead of going to the wrong one.
- With Spine's own link to ANAF, an invoice to a person in Romania was refused for not saying who the buyer is; it is accepted now.
- Spine mails the buyer when an invoice is ready (`SPINE_INVOICING_MAIL=off` stops it). The PDF is Spine's own whichever service numbers the invoice, and it no longer prints the payment provider's id.
- You are told when the year's turnover reaches 70%, 90% and 100% of the limit above which the company must charge VAT.
- If a subscription message from Stripe does not arrive, the server asks for it. ANAF is asked about an undecided invoice every hour for a day, then you are told; before, you were told after about twelve days.
- The public pages carry their text in the HTML, so a search engine can read them, and `www.` leads to the plain address. `/source`, `/docs` and `/security` work without nginx too.
- `scripts/deploy-cloud-run.mjs` deploys to Cloud Run and first shows what would change.
- The admin's Codes page no longer scrolls sideways on a phone.

### Security and privacy

- The whole code was reviewed on 2026-12-03 (S-82 to S-143, all fixed), and everything changed since by someone who had not written it on 2026-12-04: sign-in and roles on each new route, the request logs, the relay, the assistant's tools, payments and the files made on the device. [SECURITY.md](SECURITY.md) has what was found.
- Names staff search invoices by are not in an address, so not in a request log.
- The relay's database login reads Spine's copy of each account's plan and none of billing's tables, where the payment provider's ids are.
- What changed after that review was reviewed again on 2026-12-06, before 1.0.0, and nothing new was found: billing as its own part and its routes, the payment webhook, Spine's own copy of each plan and the relay's database login, the ANAF signed-copy download, invoice PDF links, a shared link's key in the address and its forgotten-key state, and the refactors of the store, the routes, the vault's keys and the screens' buttons.
- A share link is copied only if what it covers can still be worked out; a damaged one could have shared everything (S-81).
- Reading the billing details is limited, so one account cannot use up the operator's requests to Stripe (S-78), and the sign-in codes sent by mail are limited across sign-ins.
- If an emergency card cannot be taken down, the person it is for is not deleted until it can. A card that should move to a new account with the records is tried again until it has.
- Used and lapsed invitations, and the ids that let a page or a question be counted once, are now deleted on time for every account. Files kept from the demo are deleted from the browser after a day.
- Screens and legal texts were checked against the code and corrected where they promised too much. For one, a share's page no longer says the visitor's address is not kept: it is not shown to the owner or recorded with the link, but a server's log can hold it.

## 0.2.0

- Plans and payment, off unless `SPINE_BILLING=on` (M-45, `docs/billing.md`): a three-month trial with visible totals (100 pages of AI reading, 50 questions, 30 translated pages), a free plan, Essential, Premium and Family (Premium for up to six people), sold through Stripe with the operator as the seller. What each plan includes is `core/src/billing/plans.ts`; the amounts are read from the Stripe prices the operator names and are written nowhere in the code.
- Spine's own link to ANAF's e-Factura (`SPINE_INVOICING=efactura`, `docs/efactura.md`, the `spine-anaf` package): the UBL XML in CIUS-RO, the numbering, the upload, ANAF's answer, ANAF's own validation before the upload, the authorisation by certificate on the operator's page. The other way to invoice is a service, Billyou (`SPINE_INVOICING=billyou`), behind the same interface; the buyer reads Spine's own bilingual PDF either way.
- Invoices for the operator's payments: put on a queue and made at once and then every hour until done, a refund reverses the invoice with a credit note dated the day of the refund, the operator is told when one stops and mends it on the admin page or the CLI, and a buyer may withdraw from a purchase within fourteen days. The privacy notice, the terms and the refund policy (`/refunds`) say what is kept and for how long.
- VAT by buyer: "VAT on invoices" on `/admin/invoices` says whether the company is registered for VAT, from which day and whether it has joined the One Stop Shop. Not registered, an invoice carries no VAT and the art. 310 mention (outside the EU, "neimpozabil"); registered, a person in Romania is charged Romania's rate, a person in another EU country the rate of their country once the OSS is on, a person outside the EU none. An invoice keeps the rate it was made with. An invoice in another currency takes the National Bank's rate of the invoice's own day.
- A monthly (or quarterly) summary of the invoices and credit notes for the accountant on `/admin/invoices`, as a CSV and a PDF to sign, with the VAT by country and rate the One Stop Shop declaration is made from (OMFP 2634/2015, annex 1, `docs/efactura.md`).
- One company: the seller an administrator saves on `/admin/invoices` is on the invoices (Spine's own link and a service's PDF) and, where billing is on, in the footer, the terms and the pricing page.
- The privacy notice says that an invoice and its copy hold the buyer's email address and tax number and names the operator's accountant (`HEALTH_CONSENT_VERSION` 2026-11-26); the terms say the price shown includes VAT where VAT applies (`TERMS_VERSION` 2026-11-25). Everyone is asked again at their next sign-in.
- **Settings removed:** `PADDLE_*` and SPINE_CHECKOUT_URL (Stripe is the one provider), `SPINE_SELLER_*` and SPINE_OPERATOR_NAME, `_IDS` and `_ADDRESS` (the company is the saved seller; an instance with billing off names no company), and SPINE_INVOICING_VAT_PERCENT, `_ZERO_VAT` and `_EXEMPTION_CODE`. `SPINE_INVOICING_VAT_NOTE` words the art. 310 mention. The database only gains tables.
- The payment, invoicing and plan code is in two workspace packages, `spine-anaf` and `spine-billing`, and `server/src/plans/`; accounts and sign-in are one folder, `server/src/identity/`. The licence is AGPL-3.0-only for everything.
- Billyou: a company's tax id is one client, so an invoice to a buyer whose name or contact differs from the one Billyou holds under that tax id uses that client instead of failing with `CLIENT_DUPLICATE_TAX_ID`. Run against Billyou's sandbox again on 2026-11-18, now that it has the firm's address: an invoice to a Romanian buyer is accepted by its simulated e-Factura, a repeated request replays the first invoice, a buyer abroad is not sent, and the storno works. Billyou now allows VAT of 0, 9, 11 and 21 only (a 19% line is refused with `INVALID_VAT_RATE`); SPINE_INVOICING_VAT_PERCENT is still the accountant's word.
- The one-off import allowance of a yearly plan is extra pages: used automatically after the month's pages and before a top-up's, with no tickbox on the Upload page and nothing the device sends about it. The account page shows one number of extra pages, and the pricing cards say a yearly plan includes extra pages, once, to read a medical archive.
- Paddle is removed: Stripe is the one payment provider and the operator is the seller. `SPINE_BILLING_PROVIDER` defaults to `stripe` and accepts nothing else; Paddle's settings and the checkout address setting are gone, with the `checkout/` page. The refunds, privacy and terms texts name the operator and Stripe only, and their versions are raised, so everyone is asked to agree again.
- Essential, a plan between Free and Premium (5 pages a month kept three months, an import of 150, 2 GB, as many documents as wanted, questions and connections, no translation), and the numbers of the marketing plan: Free 3 pages a month (9 kept), the trial's questions (50) and translated pages (30) are totals shown from the first day and stop the next one when used, the archive staying visible and exportable.
- The admin page has settings an administrator changes without a release: the dashboard's targets, the monthly AI budget, the AI cost at which an account is reported and the days between reminder mails, each with its default (or its variable) and its bounds.
- A founding place is taken for good: not given back when a subscription is cancelled or its account deleted.
- The operator's numbers, on a page of their own, `/admin` (for an address in `SPINE_ADMIN_EMAILS`; it signs in as everything else does, shows no records, and also lists the accounts waiting for approval): sign-ups by source, checkouts and payments, how far accounts got and by week, the AI cost by plan, and where people met a limit, all counts and no person; and `SPINE_AI_BUDGET_EUR`, a monthly AI budget the operator is told about at half, four fifths and all of it.
- Mail about using Spine, with no medical content: a welcome with the first step, a reminder now and then to add an appointment's documents (`SPINE_NUDGE_DAYS`) and, two weeks before a trial ends, what the account did and the plan that fits; the last two end with a link that stops them.
- The invitation bonus: 10 pages for someone who makes an account with an account's link, once, and 50 for the account that invited them when that person first buys a plan, for at most five of them (a top-up alone, or a seat in someone else's plan, is not a purchase). The pages are a top-up's, and on the free plan they also raise the pages kept. Who invited whom is kept on the invitee's account until the purchase or ninety days, and deleted with either account; the privacy text says so and its version is raised.
- A top-up of 250 pages bought once (for the plans that add by the month), by its own Stripe price, shown on the account page and applied once per payment.
- No price is written in the code any more: the amounts on the pricing and account pages are read from Stripe's prices, in their currency; with no answer from Stripe no amount is shown and nothing is offered for sale.
- The plans' pages are 30 a month on Premium and 60 for a household, with what a month does not use kept for up to three months; the plan card shows how many pages can be added and, as small tiles, what the account has done in all (pages read, questions answered, pages translated), three numbers that only grow and are its own. Share link and archive-import lines are off the account page.
- Hidden fair-use ceilings, yearly as well as monthly (M-45): the burst guard stays monthly; a yearly ceiling on questions, translated pages and link traffic is counted over the billing year of an annual subscription or the last twelve months, and a household's over its pool. They are the operator's configuration (a file, read again every half minute, never shown, not in what a browser is sent); past one that one action is refused with a neutral message, and no cheaper model is ever swapped in. The operator is told by log and mail when an account passes about 15 euros of AI cost in a month or 80% of a ceiling, and `npm run cli -- usage` shows what each account really used. The pricing page says no monthly limit for normal use, and that abusive use may be slowed or paused.
- Follow-up reminders, on every plan (M-53): a document that says in so many words to come back ("control peste 3 luni") is proposed as a reminder, with the date worked out from it; nothing is a reminder until the owner confirms its words and date on the new Reminders page. On the day the owner, and whoever looks after the person as a guardian or as the person themselves, is mailed a line that says a reminder is due and nothing of what it is about; the server is told only a date for each, and the words stay in the encrypted records. The privacy notice names it (same consent version, hash re-recorded).
- More limits: only adding is limited, not using. Pages read are counted exactly and stop at the plan's allowance, with the smaller calls around reading kept out of the count; questions (one message each however many calls) and translated pages are counted and shown, with no allowance, so a person who has added a document can always ask about it and have it translated, for a doctor abroad too; the free plan limits how many share links are live, how many times they are opened and how many bytes they send (1 link, 20 views and 1 GB a month; what the owner's own devices fetch counts in the same bytes, and an emergency card is never stopped), and a paid plan does not; the free plan keeps up to fifty documents, held to by the app because the server cannot count sealed records; and a paid plan has a one-off allowance of 250 pages (500 for a family) for reading an archive, chosen on the Upload page.
- The privacy notice names the accounts that share a plan and what is kept about them, so its version is raised (`HEALTH_CONSENT_VERSION`) and every account is asked to agree to the new text at its next sign-in.
- Accounts can share a plan (M-52): on the family plan the account that pays invites up to five others with a link that works once, each holds a seat with the plan's features, they share its six people (each account's own included), 25 GB, 50 share links and twice Premium's monthly pages of reading, each account held to Premium's pages, and either side can end a seat. A seat gives the one who pays no access to what a member keeps, and nothing is deleted when one ends; the account page has a "Shared plan" card for it. A larger plan would be one more entry in `core/src/billing/plans.ts`.
- When the master password was accepted and the records still do not open, the screen says which part failed (the vault could not be reached, or the records could not be loaded on this device) instead of asking for the password again, and offers Try again and a short report to copy for support. Records whose pages had been put in another order could not be opened again on any device since 30 October; fixed, with nothing to repair.
- Review in the Get started list leads to the first upload waiting for its grouping, scrolled into view, while one is waiting.
- A share link is made and opened faster, and a reader is no longer left with pages the server lacks; the first refresh of an existing link sends its pages again, once, as JPEG.
- The device's own daily limit on model calls is gone: the relay's limits (per account, per share link, per demo visitor) are the only ones. `SPINE_RELAY_DAILY_CALLS=0` now means no calls at all (it meant no limit), and `SPINE_LLM_DAILY_CALLS` is no longer read.
- The emergency card prints at home on one A4 or Letter page (the steps, a 5 cm line to check the size, and the card to cut out and fold) or for a print shop (each side on a page of exactly a bank card's size, no lines, to save as a PDF). Its front gives each value a label of its own, with allergies in red, and the mark is on both sides; on a phone the card's phone number stays on one line and the editor's contact and detail fields stack.
- Documents can be translated into about forty-five languages, chosen in the same switcher as the screens; in a language the screens are not written in they stay in English, and a line at the top of the page says so. Short fixed lists (who can do what, how long a link lasts, a filter) are chosen from rather than typed into; long ones and those that take a new entry are still searched.
- The top bar always says whose records are open, with a menu to switch person or add and manage people. An invitation followed from a link waits, with a note in the page, at the top of the page of people, saying who it is from and what it allows, with Accept and Decline. Who else can open each person's records is shown under that person. A young adult who takes over their records at eighteen sees them as simply their own, the parent who kept them is paused like the other guardians and can be let back in, and the parent's device lets go of the records and says why.
- The pages a visitor reads before an account are new: a front page that shows how a document's values are read and how records are sealed before the server keeps them, and pages of detail (how it works, how records are protected, the encryption in detail, Spine for families), in English, Romanian, French and German, light and dark.
- The assistant knows today's date, so "a year ago" or "the latest" mean what you mean; it can find documents by a period, a tag or a clinic without keywords, and sees the documents each one is linked to, so a request such as "the visit and the tests it asked for" takes fewer steps.
- The server's store can be Postgres (`SPINE_STORE=postgres`, `SPINE_DATABASE_URL`), so more than one instance, or a host with no disk, can share accounts, sign-ins, the vault's index and sealed shares and the relay's counts. `npm run test:postgres` runs the accounts' tests on it.
- At eighteen the person a profile is of can take it into their own account under a new key; the people who looked after them are paused until they choose, and an emergency card published for the profile becomes theirs (M-51).
- A child's records can be kept apart with a birth date (sealed, never seen by the server); other guardians can be let in, and from sixteen the child can have an account of their own at the guardian's invitation (M-50).
- Let someone else into a person's records with a code, as someone who can change them or only read them, from the account's People page; ending it gives the records a new key (M-49). The trial and the family plan include it; Premium alone does not.
- Records for more than one person in an account (M-48): a child's or a parent's records apart from your own, each with a key, search, share links and emergency card of their own; one is open at a time. The trial allows six, the free plan and Premium one.
- The emergency card is flagged for a look after a year and its owner is mailed once a year, and a lost code can be replaced by a new one (the old stops opening at once).
- The emergency card can keep official details (identification and insurance numbers, a card number, organ donor), each on the card only when ticked, and can be printed at the size of a bank card. A person's name and a child's birth date can be corrected.
- The emergency card (M-47): the owner writes a short card, turns it on, and anyone who scans its code reads it with no account; every opening is logged and the owner is mailed. An optional code holds the card as plain text for use with no signal. It is on every plan.
- The sealed bytes can be kept in a Google Cloud Storage bucket instead of files (`SPINE_OBJECTS=gcs`, `SPINE_GCS_BUCKET`), so the server needs no disk of its own; files stay the default.
- A pricing page, a plan card on the account page, a waitlist, and a page for doctors reached from a shared page's footer; `grant-plan`, `waitlist` and `metrics` for the operator.

## 0.1.0

The first tagged version: usable for self-hosting, not yet audited (SECURITY.md).

- Records are read, searched and kept on the device; the server holds sealed pieces it cannot open (M-34 to M-38). Several devices, a recovery kit, passkeys, and a signed-in device letting a new one in.
- Scanning with the camera and uploading are one flow; a one-page upload is read at once; a failed upload says what happened.
- A new person is shown where to start, and Spine can explain itself.
- Faster reopening: a sealed copy of the vault kept in the browser (M-43), small saved parts, long-lived caching of built files.
- Sign-ins survive a restart or a deploy of the server.
- Anyone can check a site against the published code: the app says its version and commit, a `v*` tag builds and attests the web app, and `/trust` explains it in plain words (M-40).
- `SPINE_REGISTRATION=approval`: people ask for an account and the administrator approves it, with the CLI or from the app (`SPINE_ADMIN_EMAILS`). `SPINE_INSTANCE=private` labels a private deployment and refuses open signup.
