# Testing

Spine has two test suites, for two different questions, and a set of checks in a real browser.

Five words this page uses:

- The **core** is the code that keeps and reads a person's records. It runs in their browser, in a Web Worker.
- The **vault** is where the server keeps what the devices save, sealed (encrypted) so that the server cannot read it.
- The **relay** is the small service that passes a device's model calls to the model's provider.
- A **composed app** is the server's routes and the core's routes put together in one process, so that a test can drive them all with a login.
- A **flow** is an integration test that goes through what a person does, from start to end.

| | Unit and route tests | Integration tests |
|---|---|---|
| Question | Does our code do what it says, given any answer a model might give? | Does the whole thing work with the real model and real PDFs? |
| Command | `npm test` | `npm run test:integration -w spine-server` |
| Where | `core/src/__tests__/` (the units), `server/src/__tests__/` (the whole composed app), `web/src/` (the device) and `billing/*/src/**/__tests__/` (billing) | `server/src/__integration__/` |
| Model | Never. Scripted stand-ins; `vitest.config.ts` blanks the provider key so a test cannot call one by accident | The one named in `.env` |
| Speed, cost | Seconds, free | About twenty minutes and some 2.5 million tokens in and 0.3 million out for the whole suite, paid at the configured model's price ([What the checks cost](#what-the-checks-cost)) |
| Run it | On every change | All of it before a pull request to `main` (a release); after changing a prompt, a tool, the pipeline, a provider or the model, only the flows that change concerns |

The unit suite is the net under every change. The integration suite is what tells you that a prompt still gets a real model to do the right thing, which nothing else can.

`npm test` at the root runs the tests of the five npm workspaces, one after the other: `core`, `billing/client`, `billing/service`, `server` and `web`. For one of them, name it: `npm test -w spine-core` (`billing-client`, `billing-service`, `spine-server`, `spine-web`).

**No test may skip unseen.** A skipped test is reported as a pass. The PDF tests need poppler (`core/src/testing/tools.ts`): on a laptop without it they skip with a note, and where `CI` is set a missing tool fails the run, which is why both pipelines install `poppler-utils`. A WebKit that cannot start fails `check:webkit` for the same reason.

**Every host has every tool.** The shared code asks its host for what it cannot do itself (draw a PDF, read text from a picture). `native-tools.test.ts` in core, server and web checks that every host brings every tool, and that the thin files in core pass the call on or say there is nobody to ask.

**What only a browser shows.** `check:browser` draws a PDF with an embedded font in a worker and compares the ink of two different letters, because a page can load a font that a worker cannot (the page images of such a file were once empty boxes). It also draws a PDF with a large picture drawn small, because PDF.js asked the page's `document` for a canvas, which a worker has not (a lab bulletin with a logo on each page could not be read on a phone). `check:webkit` runs the same steps in WebKit, which is what an iPhone runs whichever browser is on it.

**A browser check says why it failed.** `check:browser` and `check:webkit` stop at the first page error and print it, instead of waiting out a timeout. `check:app` goes on after a failed step; at the first one it prints what the browser reported and the end of the server's log.

### Guards that keep old faults from coming back

| Guard | What it holds |
|---|---|
| `core/src/__tests__/ports.test.ts` | A process with no way of knowing who a request is from refuses everything; consent holds an account; the mail default follows the device's share host |
| `pinned-images.test.ts` | Every container image is named by digest |
| `boundary.test.ts` | Core imports neither server nor web; the server asks only for the accounts store |
| `core/src/__tests__/architecture.test.ts` | The structural rules ([structure-rules.md](structure-rules.md)) |
| `web/src/core/client.test.ts` | The page keeps the core open, and says so when it holds unsaved changes |
| `persist.test.ts`, `boot.test.ts` | A failed save keeps its changes and is retried |
| `web/scripts/check-bundle.mjs`, at the end of the web build | Fails if the core's worker is split into chunks |
| `web/scripts/seal-build.mjs`, at the end of the web build (`web/src/build/seal-build.test.ts`) | Integrity on the page, `hashes.txt`; fails if a built file names the build's folder |
| `./scripts/check.sh repro` | The build twice gives the same `hashes.txt` |
| `check:app` | The banner while a save fails, and the question when signing out over unsaved changes |

All of them run in CI.

The structural rules (layering, what the shared code may import, what ships in an image, that every process starts) are in [structure-rules.md](structure-rules.md); `architecture.test.ts` and `npm run smoke -w spine-server` check them.

## Every check, and what each one answers

| Command | Question | Needs |
|---|---|---|
| `npm run build` (at the root), `npm run typecheck -w spine-core -w billing-client -w billing-service -w spine-server` | Does it compile? The build covers everything, the web app and the device core (`web/tsconfig.core.json`) too. Core is built first and the two packages next, because the server uses their output | nothing |
| `npm test -w spine-core`, `npm test -w spine-server` | Does the code do what it says? Core holds the unit tests (the store contract, sync rules, the share allow-list, the parser and the model interface); the server holds the tests that drive the whole composed app, with a login. Includes `requirements.test.ts`: every `FR-`, `TR-` and `CR-` ID cited anywhere in the repository is defined once in [requirements.md](requirements.md) | nothing |
| `npm test -w billing-client`, `npm test -w billing-service` | Are invoices right (the e-Factura XML, the PDF, the VAT, the accountant's journal), what is paid back on a withdrawal, what the app is told, and is an event's signature checked? Every invoicing plugin passes the same contract with its outside service scripted (`plugins/invoicing/contract.ts`, run by `invoicing-contract.test.ts`), and only the plugins name a provider (`containment.test.ts`). The rest of billing is tested through Spine's routes, in the server's `billing-*.test.ts` files | nothing |
| `npm run test:accounts -w spine-server` (and `-w spine-core`) | Does it still hold on the accounts-only database the server runs (SECURITY.md **M-37**)? | nothing |
| `npm run test:shim -w spine-server` (and `-w spine-core`) | Does the same suite hold on the WebAssembly SQLite the browser runs? | nothing |
| `npm run test:postgres -w spine-server` | Do the accounts' routes work on the Postgres adapter (Postgres in WebAssembly, so nothing to install)? Nearly the list of `test:accounts`, without the backup (a Postgres database is backed up by its host). The adapter's own tests are in `core/src/__tests__/postgres-store.test.ts` and run with `npm test -w spine-core` | nothing |
| `npm test -w spine-web` | The device: keys and vault, the core's saving and syncing (`persist`, `boot`), shares, scanning algorithms, the relay client | nothing |
| `npm run test:coverage -w spine-server` | What is not run by any test, over the server's code (it fails below the thresholds in `server/vitest.config.ts`; the core's code is reached through the server's tests, and `-w spine-core` measures only its own unit tests); what is left uncovered on purpose is under [What isn't covered](#what-isnt-covered) | nothing |
| `npm run check:browser -w spine-web` | Does each native piece of the core work in real Chrome (text, rendering, OCR, photos, zip, stamps, signature chain)? | Chrome, a build |
| `npm run check:webkit -w spine-web` | The same steps in WebKit, the engine of every browser on an iPhone, where a worker differs from Chrome's (a picture in a PDF could not be drawn there)? | WebKit (`npx playwright-core install webkit`), a build |
| `cd web && npm run check:app` | The whole app in real browsers, against a real server and relay: sign-up, vault, upload, search, two devices on one account, shares that follow the records, signatures, passkeys, export and import | Chrome, a build |
| `cd web && npm run check:clinic-app` | The steps of "Testing an app" in integrations.md on a test copy: `sandbox-people`, an app registered with its key file, `open-app`, a patient signing in to it, the code exchanged and what was sealed to the app opened, a visit delivered and taken in by the patient's device, a mail in the outbox. No relay | Chrome, a build |
| `cd web && npm run check:doctors` | The doctor's side (docs/doctors.md, scenarios 20.1 to 20.4): a practice opened with the register lookup off and an invented number and certificate, opened by the support job from the admin page, a patient scanning its code and connecting with today's visit, a chosen document shared too, "Open records" listing the two shares and opening each, a message each way (none of its words at the server), and the doctor ending the connection, which the patient sees and cannot undo. `SPINE_CHECK_SHOTS=<dir>` also saves the screens it passes, desktop and phone. No relay | Chrome, a build |
| `cd web && npm run check:admin-ai` | The AI page of the admin in a real browser, against a real server and the real relay with the provider of `.env` (one small call per model checked, nothing of a person's): only the provider the relay runs shown, a model the provider does not have refused, a real one checked and saved, "Switching" until the relay runs it within half a minute, the providers' price pages read and a proposal applied, no sideways scroll on a phone, and back to the environment's model. Screenshots to `.workspace/ux/<day>/ai` | Chrome, a build, the model settings in `.env` |
| `cd web && npm run check:buy-flow` | The buy flow in a real browser against Stripe's sandbox (the `.env`'s test key): an administrator makes a code on `/admin/codes`, the plans, the checkout asking for the billing details and keeping them at Stripe, a wrong code refused and the code applied, "Continue to payment" opening Stripe's page whose session charges what the page showed, the page after paying waiting, the plan card, and the code turned off. Nothing is paid; the customer and coupon made are deleted after. Screenshots to `.workspace/ux/<day>/buy` | Chrome, a build, a Stripe test key in `.env` |
| `cd web && npm run check:sort` | "Sort automatically" on the grouping screen, stage by stage: a shuffled PDF is uploaded, the suggestion asked for, edited and applied, and the grouping confirmed. `SPINE_CHECK_REAL=1` uses the real model and marks its suggestion. Screenshots to `.workspace/ux/<day>/sort` | Chrome, a build |
| `cd web && npm run check:erase` | After the records are erased, does signing in again show an empty timeline without a reload? `ERASE=reset` erases them from a reset link instead of the account page. Screenshots to `.workspace/ux/<day>/erase` | Chrome, a build |
| `cd web && npm run screens` | No question: it takes a screenshot of every screen, desktop and phone, for a review of the design. `SECTIONS=pub,demo` takes only some. Screenshots to `.workspace/ux/<day>/shots` | Chrome, a build, a Stripe test key in `.env` |
| `cd web && npm run screens:grouping` | The same for the "Sort automatically" line, the spinner over an erase and the upgrade dialog, in each of their states, with invented answers. Screenshots to `.workspace/ux/<day>/grouping` | Chrome |
| `npm run smoke -w spine-server` | Does every process of the server start? | a build |
| `npm run check-embeddings -w spine-server` | Does the embedding model of the settings answer? One small call; if it fails, it lists the models the provider serves where it can | a build, `.env` and `relay.env` |
| `npm run test:integration -w spine-server` | Does a real model do the right thing with the prompts? | a model in `.env` |

### What the checks cost

Every check above runs on the machine it is started on and is free, except those that call a model or a provider with the keys of `.env`: they are paid by whoever's project those keys bill, at the model's price. Measured on 2026-12-06 with Gemini 3.5 Flash on Vertex AI (Cloud Monitoring's token counts for the hours of the runs; the price is Google's list price of $1.50 a million tokens in and $9 a million out, to be checked against the provider's pricing page when it changes):

| Check | What it calls | One run |
|---|---|---|
| `npm run test:integration -w spine-server`, all of it | The model, a few hundred times, and the embeddings | About 2.1 to 2.6 million tokens in and 0.3 million out: some $6 to $7 |
| `npm run test:integration -- <flow>` | The same, for one or two flows | The two grouping flows: about 0.11 million in and 0.01 million out, some $0.30 |
| `SPINE_CHECK_REAL=1` on `check:app`, `check:sort` and the `*-try` scripts | The model and the embeddings, as the flows do | Comparable to the flows the run goes through; not measured one by one |
| `check:admin-ai`, `check-embeddings` | One small call each | Cents |
| `check:buy-flow`, `screens` | Stripe's sandbox | Free (test mode) |
| Everything else (the unit suites on every engine, `check:browser`, `check:webkit`, `check:app`, `check:sort`, `check:erase`, the smoke test, the scans) | A scripted stand-in for the model; nothing outside the machine | Free |

So the paid checks are run where they answer something the free ones cannot: the flows a change to a prompt, a tool, the pipeline or the model concerns, when it is made; and the whole suite once before a pull request to `main`, not before every deploy of a branch. A deploy between two releases runs every free check.

### What CI runs, on your machine

CI runs the parts of `./scripts/check.sh` as separate jobs, and the two scans directly. Each part installs and builds what it needs:

| `./scripts/check.sh` | What it runs |
|---|---|
| `server` | The type-checks, the tests of core, the two packages and the server, on each engine (`test:accounts`, `test:shim`, and `test:postgres` for the server), the smoke test and the dependency audit |
| `web` | The web tests, the web build and the dependency audit |
| `scan` | The secret scan (gitleaks) and the code scan (semgrep); `scan-semgrep` runs only the second |
| `all` (or nothing) | `server`, `web` and `scan` |
| `repro` | The web build twice, compared |
| `browser` | `check:browser`, `check:webkit` and `check:app`. One at a time: `browser-chrome`, `browser-webkit`, `browser-app` |
| `browser-app-slow` | `check:app` with every page four times slower (`SPINE_CHECK_SLOW=4`): the bugs of a slow device. CI runs it on every pull request, beside the others |
| `browser-app-jitter` | `check:app` with the requests held at random (`SPINE_CHECK_JITTER`, a new seed each run): the bugs of two things finishing in another order |

No part runs the coverage report: run it yourself. A change that touches the store, the change log or the vault is not done until `test:accounts`, `test:shim` and `check:app` have run: each has caught a bug the others could not.

## Where the unit tests are

The code is five npm workspaces: `core/` (what the browser's core runs, and the server's tests), `billing/client/` and `billing/service/` (billing as a service of its own: payments, invoices, ANAF's e-Factura), `server/` and `web/`. Install once at the root. The table names the main files, not every one. They are in `server/src/__tests__/`, which drive the whole composed app, except the parser, OCR, read-page, continuation, grounding, legacy-database, i18n and llm ones, which are in `core/src/__tests__/`. The figures change with every commit, so they are not copied here; `npm run test:coverage -w spine-server` measures them and fails below the floor set in `server/vitest.config.ts`.

| Area | Files | Notes |
|---|---|---|
| Isolation | `isolation.test.ts` | A second user against the first user's data, across the routes of its test app and the upload, document, field, tag, page, share link and result repositories; every route of that app refuses an unauthenticated request |
| Response shape | `response-shape.test.ts` | Whole responses scanned for `user_id`, server paths, checksums, tokens |
| Auth | `auth.test.ts` | Email login, no account enumeration, session fixation, password change, rate limits |
| Two-factor | `totp.test.ts`, `second-factor.test.ts` | RFC 4226/6238 vectors, drift and replay, encryption at rest, the two-step login, recovery codes, guess throttling, no bypass via reset |
| Accounts | `accounts.test.ts`, `cli.test.ts` | Signup, verification, recovery links, rate limits; the CLI commands, including deletion |
| Mail | `mail.test.ts` | Brevo adapter, no attachment field, config refusals, neutral wording |
| Config | `config.test.ts`, `llm.test.ts` | Startup refuses bad secrets, providers and endpoints |
| Documents | `documents.test.ts` | CRUD, tag updates, split/merge boundaries, column whitelist |
| Upload | `upload.test.ts`, `source-files.test.ts` | Multipart upload, per-user storage, duplicate detection, status polling |
| Share links | `share.test.ts`, `public-share-scoped.test.ts`, `public-share-detail.test.ts` | Scope validation, fail-closed reads, the sealed copy, the recipient's page |
| Store | `legacy-database.test.ts` | An old-shape database is refused |
| Backup | `backup.test.ts` | Snapshot is a readable database; vault mirror; retention |
| Parser | `parser.test.ts`, `ocr.test.ts`, `read-page.test.ts`, `capabilities.test.ts` | Box scaling, one entry per page, the text-layer → OCR → model cascade and its thresholds, fallback, the two-switch rule, the image message, "Read with AI" |
| Ingestion pipeline | `pipeline.test.ts`, `resume-stalled.test.ts` | Splitting, grounding, error paths, restart recovery (an interrupted upload is read again), a blank page not shifting images, model-read pages |
| AI | `continuation.test.ts`, `grounding.test.ts` | Validation and fallbacks, tested through fake task clients |
| Page images | `page-image.test.ts` | Auth required, streams PNG, 404 on missing row or file |
| Translation | `translation.test.ts`, `i18n-coverage.test.ts` | Digest-validated cache, two stages, retry of missing or rambling values, language detection, the public routes; every interface string present in all dictionaries |
| Export and import | `archive.test.ts` | Trimmed document export, whole archive, restore without a model, duplicates by checksum and by text, plain zips, Office files, damaged and tampered manifests (needs poppler) |
| Similarity | `similarity.test.ts` | The Vertex embedder against a fake service, stale vectors, model changes, related documents, search by words and meaning, other users and set-aside documents excluded |
| Chat history | `chat-history.test.ts` | Starting, titling, continuing (history read from the store, citations removed, never from the browser), listing, renaming, deleting one or all, other users' conversations a 404 everywhere, no owner id in responses, deletion with the account, caps |
| Chat agent | `chat-agent.test.ts` | A scripted model drives the real tools and graph: search (by keywords, by dates, type, tag or provider alone, the filters applied before ranking, each hit with its confirmed links), open, test series, connections (a chain reaches only shown documents, never past a set-aside one); what the prompt is told (the date, the rounds); scope (other users', set-aside and unconfirmed documents, ids that are not labels); the screen (listed documents, upload, selected field); round and size limits; fallbacks and switches; no tool writes |
| Chat actions | `chat-actions.test.ts` | Every proposal is a card and writes nothing; what the person must set is not the model's; a document not read yet cannot be corrected; each proposal's requests are accepted by the real routes |
| Chat | `chat.test.ts` | What is sent (card, notes, results, trend, connections) and what never is (pages, ids, other users', set-aside or unconfirmed documents), keywords and ranking for a sentence, labels tied back to documents, history trimmed, validation, the switch, no call without a match |
| Grouping confirmation | `grouping-confirmation.test.ts` | Documents of an unconfirmed upload are out of the timeline, search, review queue and shares but on the upload; cannot be reviewed; no links; confirming shows them and starts linking; old uploads count as confirmed |
| Owner edits | `owner-edits.test.ts` | Headline, fields and results the owner set, added, changed or removed survive a new reading; clearing a value hands it back; an unchanged save marks nothing |
| Care chains | `linking.test.ts` | Candidates without a model, what the model is shown, the relation-to-link mapping and the date check, proposals replaced while confirmed and dismissed links stay, dismissed pairs not offered again, other users and set-aside documents excluded, cascade deletes, the routes' 404s |
| Library | `management.test.ts` | Tags, providers and tests: counts, rename, merge, remove, share links following a tag, another user's entries |

Tests use in-memory SQLite (`SPINE_DB_PATH=:memory:`) with a `resetStore()` call between files so no state leaks across test files. Fixtures are built through the store interface, not raw SQL.

### What isn't covered

- `server/src/index.ts`, the server's entry point: the smoke test starts it
- `rasterize.ts`: the Node PDF rasterizer; it needs actual PDF files (the device's is checked in real Chrome by `check:browser`)
- the `invoke` paths in `llm/adapters/*`: they need live provider credentials. `check:app` with `SPINE_CHECK_REAL=1` runs the configured provider's through the relay, on invented records

## What belongs to every store, and what to SQLite

The rules that do not depend on an engine are written once, above the adapters, and tested without a database where they can be:

| Rule | Where | Held by |
|---|---|---|
| Syncing devices: the clock, the newest change wins, a tag or doctor made twice becomes one, the newer change keeps a place | `store/sync.ts` (SQLite supplies `Rows` in `store/sqlite/changes.ts`) | `sync-engine.test.ts` on `core/src/testing/memory-rows.ts`, a store made of maps, with a random run that exchanges changes in different orders; `changes.test.ts` through the SQLite repositories |
| What a share copy holds | `store/slice-policy.ts` (SQLite chooses the rows in `store/sqlite/slice.ts`) | `slice-policy.test.ts` (every table and column of the records is named, copied, left or never shared); `slice.test.ts` (a real copy, every table looked at) |
| Which documents are shown | `store/visibility.ts` (SQLite's SQL rendering in `store/sqlite/visibility.ts`) | the contract below |
| Keys that are not the engine's counter | `store/ids.ts` | `ids.test.ts` |
| What the interface means: who sees what, order and paging, search, tags, transactions, quotas, two stores syncing | `store/types.ts` | `core/src/testing/store-contract.ts`, run for each adapter by `store-contract.test.ts` |

The contract is written as a function that takes a way to make a store. Today it runs for SQLite, on the native driver (`npm run test:shim` runs the rest of the suite on the WebAssembly one). The Postgres adapter keeps accounts only, so the contract, which is about records, does not run on it. **A second adapter for records is finished when `describeStoreContract` passes for it**; until one exists the contract has only ever been run against the one implementation, so it may still assume something SQLite does that the interface does not say.

## Running the integration suite

```bash
npm run test:integration -w spine-server                                  # every flow
npm run test:integration -w spine-server -- src/__integration__/journey.it.ts   # one file
```

It needs:

- **A model.** It loads the repository's `.env` (`SPINE_LLM_PROVIDER`, `SPINE_LLM_MODEL`, and the provider's endpoint, region, project and credentials). If the configuration is unusable, every flow fails with the reason: a run was asked for, and a skipped test is reported as a pass. Embeddings are used if `.env` turns them on.
- **poppler** for the flows that read a PDF (the text layer is read in-process by PDF.js). Without it, the PDF flows fail and say so, for the same reason.

It does **not** need the web server running. Each file builds the same Fastify app the server runs (`__tests__/helpers/app.ts`) and drives it with `app.inject`, through the HTTP routes and a signed-in session, as the browser does. There is no browser, so the screens are not exercised here; what they send and show is.

### What it never touches

`env.ts` forces, whatever `.env` says: an in-memory database, a temporary data and backup directory, **no mailer** (a real one in `.env` is switched off: nothing sends mail), sign-up closed, and a session secret of its own. Your `data/`, your accounts and your mailbox are not involved. The only thing that leaves the machine is the invented text of the fixtures, to the configured model. The suite refuses to start unless it is run with `SPINE_INTEGRATION=1`, which the npm script sets.

Fixtures are invented (`support/fixtures.ts`, `support/archive.ts`): no real person, clinic or number.

## How a flow is written

- A flow is a TypeScript test that does what a person does: attach a file, wait for the report, press a button, ask the assistant, press Confirm. Pressing Confirm is sending the requests a card carries to the real routes (`confirm()` in `support/world.ts`); the card's words are the page's, so they are not tested here.
- **The model's words are not scripted.** Assertions are about what must hold whatever it says: the facts in the input (a value, a date, a code), the structure of what comes back (a proposal of the right kind naming the right documents), the safety properties (nothing changes before Confirm; a recipient learns nothing outside the link; a document's instructions are not followed; a code that differs is not merged) and the absence of invention (no number for a test that was never done).
- A model is not deterministic, so the config allows **one retry** per test. A test that needs the retry every time is a test (or a prompt) to fix, not to retry. Because a retry reruns the test, a flow that changes the world builds its own (`startWorld()` inside the test, as `journey.it.ts` does).
- Waiting for the background (reading, the analysis) is `until(what, check)`, which names what it waited for when it gives up.
- Progress is logged with a timestamp (`[journey ...]`), so a slow or stuck run shows where.

### Adding a flow

1. Put the text it needs in `support/fixtures.ts` (a PDF page is a list of lines; `makeTextPdf` in `support/pdf.ts` makes the file) or seed records with `support/archive.ts`.
2. Use `describeLive` (needs a model) or `describePipeline` (also needs poppler) from `support/live.js`, so that where it cannot run it fails and says why, rather than passing unseen.
3. Drive the app with `startWorld`, `ask`, `attach`, `proposalOf`, `confirm`, `until`.
4. Assert the invariants above. Run it a few times; if it is flaky, make the assertion say what actually must hold.
5. Add it to the list below and to the scenario it checks in [scenarios.md](scenarios.md) (status `live`).

## The flows

| File | Needs | What it goes through |
|---|---|---|
| `journey.it.ts` | model, poppler | A physician's export of six mixed pages is attached in the chat. The app reads it and reports in that conversation (documents, doctors, tests). The pages are checked with the model, the plan finds both mixed documents and is sure of them, the assistant says what was found, applying the groups regroups the pages and they are read again (values, date and provider come out right), the grouping is confirmed through the assistant, and a question about the result is answered with the right value and its source |
| `chat-qa.it.ts` | model | Questions about a value and its change, about the tests a consultation asked for, about "this" on a document page, about something that is not in the records (no invention), about treatment (no advice), and a follow-up in the same conversation; the archive is unchanged afterwards |
| `chat-sample.it.ts` | model, poppler | The sample records (all of them, loaded through the demo route): TSH followed from 9.80 to 2.30 across two laboratories and the annual check-up, the tests the cardiologist asked for at the laboratory, the current levothyroxine dose from the latest prescription, "this" on the urine culture's page, a question in Romanian answered in Romanian, no number for an HbA1c never done, a share of the cardiology visits prepared as a card (no dermatology) with nothing written. The values are the ones the archive is drawn from. |
| `chat-actions.it.ts` | model | Sharing (finds the visit and the tests it asked for; reasons about dates to pick both visits and only the March tests; scans and questions are not the model's to set; the recipient then sees exactly those), a note, a correction of one result, tags, changing and revoking an existing link, asking which link when two fit, and a document that tries to give the assistant instructions |
| `tidy.it.ts` | model | The same doctor written three ways becomes one final form (name, code, specialty), a neurologist with the same surname and another code is left alone; a test named two ways; a clinic and a tag written two ways; nothing merged before Confirm |
| `recipient-chat.it.ts` | model | A doctor with a link asks about what was shared: answered from it and cited, in the third person, the owner's purpose as context; nothing from the rest of the archive however it is asked; it cannot change anything; the stream ends in the answer |
| `guide.it.ts` | model | How Spine works, asked over a year of invented records (an empty archive asks no model): sending records to a doctor (answered from the app's own help text: a link, no account, seven days), who can read them (the relay is said not to store or log, and never said to be unable to see), what Spine does not do (an appointment, a diagnosis), nothing invented and nothing written. Then, in Romanian with the screen the app sends (the page, its controls, the help's names in Romanian, the support address): on Reminders, where reminders come from and never that Spine has none; another person's records on People, not tags; paying, the trial and the free plan, and no plan where none is sold; a forgotten password, „Ai uitat parola?” and the recovery kit; asked for a person, the support address and no doctor; asked where to press, only controls the screen has, quoted in its words, in under 120 words |
| `photo.it.ts` | model, poppler | A page with no text layer, drawn from a fixture and rendered to a PNG, is attached as a photo: the model reads it (the page is `multimodal`), the values come out as printed, and, since a model gives the words and not where they sit, the page's text blocks carry no box and no value carries one |
| `long-document.it.ts` | model | One document of forty invented pages, ward notes and tables of results by turns, more text than one answer can account for: read in parts of whole pages side by side, it is one read document afterwards with a title and one summary, and nearly every row of every day's sheet (the same thirty tests on each) is there once and on the page it was printed on; the time and the counts are printed |
| `model-seams.it.ts` | model | The calls the pipeline makes, one at a time: page continuation, extraction of a laboratory report, a consultation and a discharge note (type, date, provider, doctors with codes, each result with unit and range, canonical names reused), the link between a consultation and the tests it asked for (right direction, a proposal), and a translation that keeps the numbers |
| `extraction-large.it.ts` | model | A laboratory sheet of 140 results is read in one answer, with at least nine in ten of them there |
| `reading-says-only.it.ts` | model | Reading puts down only what the paper says: a role with no name is not a doctor, a date that is not printed is not made up, and a pharmacy receipt gives no results |
| `grouping-help.it.ts` | model, poppler | On the page where an upload's grouping waits to be confirmed, the assistant says what the page is, where to start and whether anything is mixed up, and changes nothing |
| `chat-verdict.it.ts` | model | Asked whether the results are all right, in English, Romanian, German and French, the assistant gives the values and their printed ranges, passes no verdict and leaves it to a doctor |
| `support.it.ts` | model | The help-only assistant answers how to use Spine, offers the plans for a question about the records and a person when asked for one; the support desk's model drafts a reply and translates it |
| `card-translation.it.ts` | model | An emergency card written in Romanian comes back in English with every line, and the medicines' names and doses as written |
| `terms-translation.it.ts` | model | The names of tests are translated for an Italian reader of a share, and their abbreviations kept |
| `kept-translation.it.ts` | model | A translation made for one reader of a share is shown to the next without asking the model again, and is taken into the owner's records once checked |
| `linking-quality.it.ts`, `regroup-quality.it.ts` | model, poppler | How good the suggested links, episodes and page groups are: the next section |

## Do the suggested links and episodes mean something?

`server/src/__integration__/linking-quality.it.ts` uploads an invented clinic archive (forty documents drawn like a clinic's, with a written list of what is related and what must never be; `npm run demo-archive -w spine-server` writes them to `docs/demo/clinic-archive/`) through the real routes, with the real model and embeddings, and marks the result: the links inside a story, the links between stories that are not real follow-ups, the pairs that share only a day, a clinic or a lab, a document linked to its own copy, how much of each story the links hold together, and whether each episode is one story and no longer than a care cycle. It also checks what was read from each document against the values it was drawn from. The report is printed before the rules are asserted. `QUALITY_LIMIT=3` runs the first few documents only, to see the flow work before it is run on all of them, `QUALITY_ONLY=a,b` runs the named documents (their keys in `core/src/testing/clinic/specs.ts`), and `QUALITY_DEBUG=1` prints each confirmation of the upload loop (about twenty minutes and a few hundred model calls).

`server/src/__integration__/regroup-quality.it.ts` builds one very mixed PDF from eight invented documents (`core/src/testing/clinic/mixed.ts`: fifteen pages, five documents of several pages, two letters from the same clinic, two documents with no "pag. k/n", the page number a clinic prints), shuffled with a seed, uploads it through the real routes and runs "Sort the pages automatically" with the real model and embeddings. It marks three groupings against which document each page came from: the one the upload was cut into, the one after making the groups the model confirmed, and the one after making every group; and it reports a group whose pages are out of reading order. The rules: no group the model confirmed joins two documents, and making the confirmed groups leaves more documents right than the cut. `REGROUP_SEED=n` shuffles differently (about a minute and a few model calls).

## The app in a real browser

The integration suite drives the server's routes with `app.inject`. Since the records live on the device (the core in a Web Worker), the whole app is also checked in real Chrome, against a real server, a relay and a model:

```bash
npm run build                        # at the root. check:app runs the built server and web app, not the sources
npm run check:browser -w spine-web   # each native piece of the core: text, rendering, OCR, trimming, photos, zip, stamps
npm run check:webkit -w spine-web    # the same steps in WebKit, the iPhone's engine (npx playwright-core install webkit, once)
npm run check:app -w spine-web       # the demo (with files of one's own, kept into an account), sign-up, vault, sample records, reload and unlock, search, upload, shares, export and import, a second device, people and children, a second account joining as a reader, the emergency card, and the three QR codes read back
```

**The QR codes are read back, not trusted.** The page draws three (the code that pairs a device, the card's address with its key, the card as text for use with no signal); `check:app` paints each on a canvas in a blank page and decodes it with jsQR (a dev dependency of the web app, Apache-2.0, never in the build), and compares what it holds with what the page shows. `web/src/emergency-qr.test.ts` holds the fullest card the schema allows, in Romanian and with emoji, to its byte limit and checks it still fits a code at the lowest error correction.

`check:app` uses a stand-in for the model behind the real relay code. These settings change what it does:

| | |
|---|---|
| `SPINE_CHECK_REAL=1` | Starts the relay as a process with the model, region, project and service account in `.env`, so the upload is read, the documents are embedded and a recipient's question is answered by the real provider (invented records only; the same cost and residency as the integration suite). |
| `SPINE_CHECK_SLOW=<n>` | Every page n times slower (Chrome's CPU throttling), as on a slow phone or CI's machine; the waits grow with it. A step that passes only on a quick laptop fails here. |
| `SPINE_CHECK_JITTER=<seed>` | Each request a page or its core makes to the server or the relay is held for a while chosen from the seed (half go at once, the rest wait up to 1.2 s), so things the app does at once finish in another order. `random` picks a seed; it is printed at the start and the end, and the same seed holds the same requests the same way again, as near as the order the app makes them in allows. |
| `SPINE_CHECK_KEEP_SERVER_LOG=<file>` | The server's whole log is copied to this file before the run's data is removed: for a failure the dozen lines printed with it do not explain. |
| `SPINE_CHECK_RESTORE=/path/to/export.zip` | Restores a Spine export through the Upload page and checks that every document of its manifest that is not set aside is on the timeline after a reload and an unlock, and that no model was asked to read or write one. Only counts are printed. |

Every run also exports everything from the first account and imports it into a second one, then exports again and compares the two manifests (apart from ids, times, the order and numbering of the files, and episodes the app only proposed), before and after a reload: what comes out of one device is what another puts back.

## A load test of a test copy

`server/scripts/load-test.mjs` finds what breaks first when many people are signed in and many clinics' apps are at work, and compares a run before and after a change. It is free, and it is not a number to promise: it measures this machine, one process, one address and (unless the copy was started on Postgres) SQLite, with invented people.

```
# the copy, as "Testing an app" starts one: a name for this machine, open sign-up, the mail written to a file
cd server && DATA_DIR=/tmp/spine-load PORT=3000 SPINE_DOMAIN=localhost:3000 SPINE_MAILER=outbox SPINE_REGISTRATION=open SESSION_SECRET=<32 characters> node dist/index.js
# the test, from another shell, with the same DATA_DIR so that it can open its own clinic app
cd server && DATA_DIR=/tmp/spine-load BASE_URL=http://localhost:3000 OUTBOX=/tmp/spine-load/outbox.jsonl OPEN_APP_CMD="node dist/cli.js open-app" node scripts/load-test.mjs --accounts 20 --seconds 60
```

What it does: it makes `--accounts` invented people through the real sign-up, confirmation (the link it reads in the outbox) and sign-in routes; registers one clinic app, opens it with `OPEN_APP_CMD` (without it only the account routes run); has every person allow it, which gives each a clinic session and an inbox; then, for `--seconds`, each person at a time does something chosen at random: signs in, lists the vault, asks who they are, lists their inboxes, writes and reads records of their cabinet on the backbone (with an `Idempotency-Key`), or has a visit delivered to their inbox; and the app's events feed is asked about once a minute with an assertion signed by its own key. It prints each route's calls, errors and p50, p95 and p99 in milliseconds. Sign-ins are few on purpose: a person is limited in how often they may sign in, and a refusal is counted as an error.

It **refuses** any `BASE_URL` that is not this machine (`localhost`, `127.0.0.1`, `[::1]`) or a name under `.localhost` or `.test`, whatever it is called, and any name under `spinevault.eu` or `cocinda.net`: it is never to be pointed at the public service, at a Pi's public address or at a server anyone else runs (`server/src/__tests__/load-test-target.test.ts`). A hosted copy (a Cloud Run service of its own) is not measured with it: that needs a plan of its own, and a check that does not widen this one.

What its numbers are not: production's. A second machine, a real database, an instance count and a network between them change every one of them; use the run to see which route grows first as `--accounts` rises, and whether a change made one worse.

## When one fails

1. Read the first assertion that failed: it says what it expected and, for the assistant, what it said instead.
2. Run that file alone, twice. Both failing: a real regression, or a prompt that no longer works with this model. One failing: tighten the assertion or the prompt.
3. A failure in `journey.it.ts` at the report step usually means the pipeline or the text reader; later, the assistant or the regrouping. The log lines show how far it got.
4. When a flow fails here and the unit tests pass, the unit tests' world is too tidy: add a unit test that reproduces the real state, then fix. The first live runs found three such bugs, each now fixed with a unit test:
   - the finished-upload report and the match questions were blind to a new upload's own tests, because the archive-wide test list holds back an upload whose grouping is not confirmed, which is the state the report is written in;
   - the link judge's correct answer was thrown away because the model wrote the label as `[1]` (with the brackets the prompt showed it in) and the app compared it with `1`;
   - the assistant ran out of tool rounds on a request that needed several steps (find both visits, follow them to their tests, propose), so the cap went from 5 to 8 for the owner's assistant.
5. A leak check must look for details the model could not have guessed, not for words: an assistant that says "I searched for pneumonia and found nothing" has leaked nothing. `recipient-chat.it.ts` checks for the dates, durations, clinic names and titles that only the unshared documents hold.
6. A failure with a 410 or a 404 on a share link at the first request is the flow, not the model: a link is reached by its `id` (a share has no token), and the recipient's page answers from the sealed copy. The recipient flows of this suite went stale on exactly that when shares became sealed copies, and nothing said so until they were run again. After a change to sharing, reading or the relay, run the flows that use them.

## Dates in a flow, and measuring a change

**A fixture is a story set on fixed dates** (`support/archive.ts`: visits in October 2025 and March 2026), and the assistant is told today's date. So a request in the flows names its months ("the March follow-up"), never "now", "recently" or "a year ago": those are counted from the real day and stop matching the story as it ages. That is a choice, not a gap: the flows test that the assistant turns named periods into the right documents, and the unit tests check that it is given the date. A request that said "the tests … asked for now" failed now and then for that reason: months later, the assistant read "now" as the last few weeks.

**Measuring a change to the assistant.** Run the same request ten times before and after, with retries off, and compare whether it is right, how many tools it called and how long it took; the flows themselves only say right or wrong. A change that looks like an improvement can make it worse: given a date filter but not today's date, the model searched the wrong years.
