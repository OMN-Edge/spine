# CLAUDE.md

Personal medical document archive. Uploads PDFs, uses AI to split, extract, and index content, and generates scoped share links for doctors.

## Conventions

- **No AI attribution in git history.** Do not add `Co-Authored-By`, `Claude-Session`, or any similar trailer to commit messages or PR descriptions. This overrides the default Claude Code attribution behaviour.
- **Commit when a unit of work is complete**, not per exchange. Leave in-progress work in the working tree and say what is pending instead of sealing a draft.
- **Do not hard-wrap prose** in docs or Markdown. A paragraph or list item is one line; the editor wraps it, and a diff shows the sentence that changed.
- **Structure is checked, not judged.** `docs/structure-rules.md` defines what "clean" means here (rules S1-S17, two known exceptions, E1 and E2); `core/src/__tests__/architecture.test.ts` and `server/scripts/smoke-entrypoints.mjs` enforce it. A change that needs an exception edits the test and that page in the same commit. "Done" for a structural change means those, `check:browser` and `check:app` pass, not only the unit tests.
- **A check fits the change.** Every commit: the unit tests of what it touched and the type-checks. `check:browser` and `check:app`: when a flow or the structure changed, and before a deploy. The real-model flows: see Tests. Before a deploy, every free check `web/package.json` and `server/package.json` define runs (`check:erase` and `check:sort` too), and each suite on each engine (`test:accounts`, `test:shim`, `test:postgres`); one skipped is named with the reason. The checks that call a model or a provider are paid (docs/testing.md, "What the checks cost"): only the flows a change concerns when it is made, the whole real-model suite once before a pull request to `main`.
- **Which skills, when** (the owner's `product-development` plugin, where it is installed). `development` for any change to code, however small; `codebase-review` before a release and after a feature that touched several areas; `security-audit` when routing, sign-in, sharing, storage, keys or a provider change; `ux-review` for a screen, the copy, a mail or a document the product makes; `workspace` before anything is written to `.workspace/`.

## Repo layout

```
spine/
├── ARCHITECTURE.md         # Components, trust boundaries, data flows
├── SECURITY.md             # Principles, controls, known gaps, how to report a vulnerability
├── CONTRIBUTING.md         # GitHub is canonical; licence, checks, no real data
├── Dockerfile, compose.yaml, Caddyfile  # one-command self-host (docs/self-host.md)
├── install.sh              # All install steps: -a (all of them), -d (deps), -e (.env and relay.env, secrets generated), -b (build), -s (services), -r (the relay here), -n (nginx+cert), -u (a test machine follows a branch: docs/releasing.md)
├── relay.env               # The relay's provider credential when it runs beside the server (copy from relay.env.example); the server never reads it
├── .env                    # Runtime config (copy from .env.example)
├── package.json            # npm workspaces: core, server, web (one install, one lockfile at the root)
├── core/                   # `spine-core`: everything the device's core (a Web Worker) runs, and the server too. Built to core/dist; web and the tests use core/src
│   └── src/
│       ├── config.ts       # env parsed + validated once at startup; resolveDataDir() is the one place DATA_DIR is decided
│       ├── build-stamp.ts  # port: which build is running (version and commit), registered by the device; an export names it (`made_by`)
│       ├── consent.ts      # the versions of the texts a person agrees to, and whether an account has agreed (the device's own user is created with them)
│       ├── identity.ts     # port: who the open person is (the profile's name and birth date), registered by the device; the emergency card and a share link start from it, so a name is written once
│       ├── share-host.ts   # port: what a device does for a share (seal and send the copy, answer a request); the device registers it, and a process without one cannot make a share
│       ├── http.ts         # the request, reply and app the route files are written against (core's own types; no framework): the server's tests give them Fastify (`server/src/http-host.ts`), the device its own router (`web/src/core/local-app.ts`)
│       ├── logger.ts       # the logger for modules without the app; server/src/index.ts points it at the structured log
│       ├── parser/         # parser interface: types.ts (the contract), index.ts (registry), adapters/{sidecar,ocr,multimodal,hybrid}.ts (`sidecar.ts` is the `text` parser), ocr.ts (asks the OCR tool)
│       ├── files.ts, digest.ts  # ports: the files (originals, page images, scratch) and the hashing the shared code uses, registered with useFiles / useDigests by the device and by the tests' setup (Node's); settings (the environment) are a port too, `useSettings` in config.ts
│       ├── native-tools.ts # NativeTools: what the shared code asks the machine for (render a PDF, OCR, pictures, zips ...), registered by the device and by the server's tests
│       ├── relay/protocol.ts  # the neutral wire format of a device's model calls (the relay service itself is in server/)
│       ├── translation.ts  # translateDocument(): on-demand, cached by digest; languages.ts lists the languages documents are translated into, the four the screens are written in, and the six a share's reader's pages are written in (Italian and Spanish too)
│       ├── embedding/      # embedder interface: types.ts, index.ts (registry), adapters/{none,relay}.ts (`vertex` is the relay service's)
│       ├── similarity/     # card.ts (what a document is embedded as), index.ts (sync, related, hybrid search)
│       ├── chat/           # agent.ts (the LangGraph agent and its read-only tools), screen.ts (what is on screen, resolved), index.ts (askQuestion; the fixed-pipeline fallback), retrieval.ts (keywords, fused search)
│       ├── episodes/       # index.ts: proposing episodes from the data (no model), scheduleEpisodes(); cluster.ts: joining documents by links, nearest first, within a care cycle
│       ├── linking/        # index.ts: candidates (no model), the judge, links as proposals, the chain; copies.ts: a document held twice
│       ├── billing/clinic-plans.ts # what keeping a clinic's records costs its app: the sizes, and which one a month falls in (docs/billing.md, "Clinics")
│       ├── billing/plans.ts # the plans, what each includes (seats and people among it), entitlementsOf() and planFor(): the one place a limit is written (the server enforces, the account page shows)
│       ├── reminders/index.ts, reminder-host.ts # follow-up reminders: proposing them from what a document says, their dates, and the port the device tells them to the server through (the words never go); routes/reminders.ts confirms them
│       ├── plan-limits.ts  # what a plan limits that only the app can count (pages), told to the core by the page
│       ├── emergency.ts    # the emergency card: what is on it (zod), cardText() for the offline code; routes/emergency.ts edits and publishes it through the share host
│       ├── matching/       # whether two names are one test, doctor, clinic or tag: similar.ts, same-tests.ts, test-synonyms.ts
│       ├── regroup/        # sorting an upload's pages into documents automatically
│       ├── help.ts         # what Spine says of itself: the help topics, read by the screens and the assistant
│       ├── tags.ts         # STARTER_TAGS and cleanTag(): what a tag is and a new account starts with
│       ├── share-scope.ts  # the only place a share-link scope is validated or resolved
│       ├── share-code.ts   # the eight characters made from a visitor's key that the owner and the visitor compare before an approval (S-40)
│       ├── dropbox-certificate.ts # the message an app's signing key signs to vouch for a clinic's drop-box key (docs/clinic-backbone.md, step 9): the server checks it, a patient's device checks it with the app's pinned key
│       ├── clinic-record.ts # a visit's record a clinic's app sends with a file or alone (docs/integrations.md, step 4): its form, checked, written out as text, and read in place of the file, the model reading only its free text
│       ├── kept-files.ts   # what a kept file (a large scan sent with a visit) is made of: pieces of 16 MiB at most, each a vault file; routes/kept-files.ts takes them in and reads none
│       ├── llm/            # LLM interface: types.ts, prompts.ts, chat-llm.ts, index.ts (registry), adapters/
│       ├── store/          # store interface: types.ts (interfaces), index.ts (registry), sync.ts (the rules for syncing devices, any store), slice-policy.ts (what a share copy holds), visibility.ts (which documents are shown), ids.ts, owner.ts, sqlite/ (records and accounts; browser.ts is the one file the device imports), postgres/ (the server's accounts only, over a pool the host registers with `usePool`: `pool.ts` is the port, `query.ts` the helpers and transaction type, `store.ts` the assembly and `schema-accounts.ts` the tables, with one file for each group of repositories: `users.ts`, `small.ts` (sessions, usage, enrolments), `vault.ts`, `shared.ts`, `billing.ts`, `delegations.ts`, `family.ts`, `maintenance.ts`), practices.ts (doctors' practices, patients' inboxes and clinic apps, one text for both engines), backbone.ts (the clinic backbone, the same), clinic-billing.ts (how an app stands with paying for its clinics, the same), clinic-people.ts (the clinics' people, who sign in inside an app, and their ways in, the same), clinic-patients.ts (how an app's patients open their copies, the same), clinics-to-people.ts (a database made before that, moved over at start-up), practice-schema.ts and backbone-schema.ts (their tables), types/practices.ts and types/backbone.ts (their interfaces)
│       ├── archive/        # export.ts (a document or the whole archive as a zip), import.ts (Spine export or plain zip), import-file.ts (restore one file, no model), restore-again.ts (what an export said of a file, kept until it is restored, and a failed restore run again from it), manifest.ts (zod schema, fingerprint), zip-read.ts, pdf-pages.ts
│       ├── ingestion/      # accept-upload.ts, jobs.ts, pipeline.ts, extraction.ts, continuation.ts, grounding.ts, rasterize.ts, pdf-text.ts (the PDF text layer, PDF.js)
│       ├── routes/         # the records routes (documents.ts, source-files.ts, share.ts, public-share.ts, tags.ts, trends.ts, doctors.ts, kept-files.ts, ...) and middleware.ts; the device's LocalApp registers these
│       ├── testing/        # (in no build; the tests and the server's type-check read the source) helpers the tests of core and server share (seed data, a scripted model, a software authenticator, the store contract suite)
│       └── __tests__/      # Vitest tests of core (the units; the tests that drive the whole composed app are in server/)
├── server/                 # `spine-server`: Node.js + Fastify. Only what the server runs; the records routes are registered by the device, not here
│   └── src/
│       ├── index.ts        # registers the account routes, the vault, sealed shares and the relay pass; sets the accounts-only store scope
│       ├── config.ts       # the settings only the server has (port, secret, registration, mailer, session, vault and share limits); loadConfig reads them with core's
│       ├── store.ts        # useAccountsStore(): the store this process keeps (accounts only); identity/session-auth.ts: sessions, `authenticate` and the server's RequestAuth (now in identity/)
│       ├── http-host.ts, rate-limit.ts  # Fastify as core's HttpApp (asHttp, asPlugin); windowLimiter(): per-key limits the Fastify plugin cannot stack
│       ├── identity/       # accounts and sign-in behind one door (index.ts; S14): accounts.ts, sessions.ts, session-auth.ts, user-tokens.ts, passwords.ts (argon2id hash/verify, policy, email normalisation), totp.ts (RFC 6238 codes, secret encryption at rest, recovery codes; pure), second-factor.ts (checkSecondFactor(): joins totp.ts to the store; atomic spend), email-code.ts (the second step by mail, S-20: the six-digit code, its keyed hash in the pending login, the mail), passkeys.ts, notify.ts (account mail: new browser, password or 2FA change; never records), allowances.ts (addresses the operator lets in before they ask, under SPINE_REGISTRATION=approval)
│       ├── legal.ts, vault-files.ts, shared-files.ts  # the legal texts, the vault's and sealed shares' files
│       ├── mail/           # mailer interface: types.ts, index.ts (registry), adapters/{none,brevo,outbox}.ts (outbox: each message written to a file, for a test copy only)
│       ├── native/         # the Node versions of the tools the shared code asks for (poppler, Tesseract, sharp, pdfkit, yauzl, yazl, maxmind): for the tests that run the whole app on Node; none is used in production
│       ├── objects/        # the object store the sealed bytes go to: types.ts (the port), filesystem.ts and gcs.ts (the adapters), index.ts (SPINE_OBJECTS; `useObjects` is called by `useAccountsStore`); vault-files.ts and shared-files.ts build the keys
│       ├── plans/          # what Spine's plans are made of, kept out of billing (S16): the meters and what they allow (gate.ts, budget.ts, cost.ts, fair-use.ts, fair-use-admin.ts, carry.ts, window.ts, watch.ts, totals.ts, links.ts), the seats (seat.ts), the limits routes ask (entitlements.ts), the top-up and invitation bonus (addons.ts, invitations.ts), products.ts (Spine's plans in the prices the billing service has on sale), view.ts (what the account page shows of a plan) and the mails of plans, invoices and withdrawals paid back in the person's language (plan-mail.ts, invoice-mail.ts, withdrawal-mail.ts, clinic-mail.ts), and clinic-prices.ts (the clinics' sizes in the service's products)
│       ├── billing/        # the only place that knows the billing service, Onorat (S15, S16; docs/billing.md): client.ts (its calls, through `@omn-edge/onorat-client`, and what is kept of the answers), settings.ts (SPINE_BILLING, SPINE_BILLING_URL, SPINE_BILLING_KEY, SPINE_BILLING_EVENTS_SECRET, SPINE_INVOICING_MAIL), receive.ts (a signed event checked and applied once), events.ts (what Spine does about each: the plan, invitation rewards, top-up pages, its mails), subscription.ts (Spine's copy of each account's plan, the `plan_state` table, which plans, seats, gates and the relay read), withdrawal.ts (the service's page to withdraw on, the pages of a top-up used and taken back), clinics.ts (an app's developer pays for its clinics: the month told to the service, what is owed, the view), leave.ts (a deleted account leaves billing first)
│       ├── geo.ts          # the country a share was opened from (maxmind, reading data/geoip/country.mmdb or SPINE_GEOIP_DB, or the newest geoip/country-*.mmdb of the bucket where there is no disk; looked at again every minute, or ten: the one native library the production server uses
│       ├── geoip-update.ts # downloads that file (ip-location-db "user-country", public domain) and checks it before it replaces the one in use; best effort, always ends well; run by install.sh -s and daily before the backup
│       ├── providers.ts    # registers the model providers the relay service runs; llm/adapters/ (anthropic, vertex) and embedding/adapters/ (vertex) hold them
│       ├── driver-native.ts, driver-pg.ts # the native SQLite driver and the `pg` pool, both registered by useAccountsStore(); the store config says which is opened
│       ├── dashboard.ts, operator-settings.ts, lifecycle.ts  # the numbers of the admin page (counts, never a person), the settings an administrator changes there (the targets, the AI budget and alert, the reminder interval; kept in `operator_settings`), and the mail about using Spine (welcome, reminder, trial summary; no medical content, with a link that stops them); routes/admin.ts serves the page's data
│       ├── cli.ts          # operator commands: create-user, set-password, reset-link, disable-2fa, delete-user, approve-user, allow-signup, allowed-signups, allow-signup-remove, grant-plan, revoke-plan, waitlist, waitlist-remove, metrics, usage, list-users, open-app, give-app, sandbox-people, check-embeddings; sandbox.ts and sandbox-host.ts: sandbox-people and what counts as a test copy (docs/integrations.md, "Testing an app")
│       ├── trust-proxy.ts  # the only addresses whose X-Forwarded-For is believed (loopback, SPINE_TRUSTED_PROXIES), or the platform's hops (SPINE_TRUSTED_HOPS, Cloud Run) (one hop on Cloud Run itself, or two behind a load balancer whose SPINE_EDGE_SECRET the request carries); limiters key on req.ip
│       ├── headers.ts, limits.ts, jobs.ts, local-files.ts  # for a host with no proxy of ours and no disk (docs/deploy-cloud-run.md): the security headers the server sets (SPINE_SERVER_HEADERS), limits counted in the database for every instance (SPINE_LIMITS), the hourly work as `node dist/jobs.js` (SPINE_JOBS), and whether the process keeps a file at all
│       ├── staff/          # the jobs on the operator's side (support, billing, marketing): who holds one, at look or change, their notices and hours
│       ├── seo.ts          # robots.txt and sitemap.xml from SPINE_DOMAIN, from the pages the web build lists (web/seo-pages.json, web/scripts/seo-pages.mjs); noindex and a canonical link on any other host
│       ├── disk-space.ts, permissions.ts  # the free-space reserve a sealed write must leave (`SPINE_MIN_FREE_MB`, S-56); the modes data and backups are made with and the start-up check that the data directory is closed (S-61)
│       ├── read-budget.ts, read-slots.ts  # bytes of a share one source may read an hour, and reads of sealed objects one account may have open at once (S-57, S-58)
│       ├── same-origin.ts, reset-proof.ts # a request that changes something must come from the app's own origin (S-50); the signature a reset must carry, checked against the vault's verifier (S-38)
│       ├── trust-anchors.ts, vault-keys.ts, backup.ts  # the signature trust anchors, the vault's keys, the VACUUM INTO snapshot + vault mirror run by spine-backup.timer
│       ├── relay/          # the relay service: token.ts (the pass), relay.ts (checks, runs the task through the configured provider adapter, stores nothing), serve.ts (reads the settings and listens), main.ts (`node dist/relay/main.js`: registers the store and the vendors, then serves)
│       ├── practices/      # doctors on Spine (docs/doctors.md): register.ts (the register step, the one CMSR lookup), certificates.ts, mail.ts, slug.ts (a practice's random address); routes/practices.ts serves them
│       ├── apps/           # "Sign in with Spine" for clinic apps (docs/integrations.md): tokens.ts (the EdDSA signer, pairwise subjects, PKCE), usage.ts (what each app used, by month), openapi.ts (the routes an app calls, described), guides.ts (the guides read from docs/), assertion.ts (an app's own signed assertion, RFC 7523, proving which open app a request is from), dpop.ts (the proofs a clinic's person's page signs, RFC 9449: their sign-in, session and calls are bound to its key), mcp.ts (the documentation as an MCP server), events.ts (what happened between a person and an app: the person's log and the app's feed), give.ts (an app whose developer's account was deleted, given to another account by the support job, with its mail); routes/apps.ts and routes/developers.ts serve them; routes/inboxes.ts is a patient's inbox for an app's visits, inbox-studies.ts a large file in a visit
│       ├── backbone/       # the clinic backbone (docs/clinic-backbone.md): session.ts (a clinic person's session, bound to their page's key), challenge.ts (a passkey's challenge, a browser seen before), recovery-proof.ts (an owner who lost every way in proves the printed recovery key), people-mail.ts (the codes and the notices of a changed way in), erase.ts (a person who deletes how they sign in), notify.ts (a new drop-box key or clinic, a changed role, someone who waits to be let back in, told to its people by mail), members.ts (who works at an app's clinics, told to the app: the `spine_clinics` claim, the feed's `member_*`, the members route); routes/clinic-people.ts is how the clinic's people sign in, routes/clinic-patients.ts how a patient with no Spine account opens their key, routes/backbone.ts serves the rest, routes/deposits.ts the files patients send to a clinic's drop box
│       ├── uploads/pieces.ts, idempotency.ts, ranges.ts  # a large upload in `Content-Range` pieces (a clinic's record, a study); a write sent again with its `Idempotency-Key` answered once; a read in part (`Range`)
│       ├── routes/         # auth.ts (login + second step), accounts.ts, totp.ts, passkeys.ts, enrolment.ts (a device let in by one that is signed in), sessions.ts, own-account.ts, vault.ts, shared.ts, family.ts (accounts that share one plan, each holding a seat), reminders.ts (the dates of follow-up reminders, and the mail on the day), relay.ts, trust-anchors.ts, practices.ts, apps.ts, developers.ts, backbone.ts, patient-copies.ts (a patient's copy of their care file, kept by the clinic's app), deposits.ts, inboxes.ts, and others (admin, billing, support, staff, ...)
│       ├── testing/        # stand-in.ts (a model for tests), stand-in-relay.ts (the relay's entry point with it, for check:app), stand-in-billing.ts (the billing service for tests) and stand-in-billing-server.ts (the same over HTTP with a page to pay on, for the browser checks): in no build
│       └── __tests__/      # Vitest tests that drive the composed app, plus helpers/app.ts (buildTestApp) and helpers/seed.ts
├── web/                    # React + Vite + Tailwind; pages/Admin.tsx is `/admin`, the operator's page outside the app (components/operator/), pages/Pricing.tsx the public plans, crypto/ the keys and the vault, components/support/ the conversation with a person, browser-check/ the checks in real browsers; the chat's parts are `@omn-edge/chat-kit`, installed from a release of its own repository (S17)
├── deploy/                 # gcp/ (one VM, docs/deploy-gcp.md) and cloud-run/ (services, job and build, docs/deploy-cloud-run.md): settings with no secret in them
├── nginx/                  # Site config template (spine.conf), the relay's site (spine-relay.conf), /source /docs /security redirects; security.txt is the server's answer
└── systemd/                # spine-web.service, spine-backup.{service,timer}, spine-update.{service,timer} (install.sh -u)
```

## Common commands

```bash
# Everything, first time (asks for what is not in the environment)
sudo SPINE_DOMAIN=spine.example.com ./install.sh -a

# Install deps (first time, needs sudo)
sudo ./install.sh -d

# Write .env (and relay.env, given ANTHROPIC_API_KEY) with generated secrets; an existing file is left alone
./install.sh -e

# Build everything (server TS + React)
./install.sh -b

# Install and start systemd services
sudo ./install.sh -s

# The relay on this machine (needs relay.env and SPINE_RELAY_DOMAIN)
sudo ./install.sh -r

# Issue Let's Encrypt cert and install nginx config (the relay's too when SPINE_RELAY_DOMAIN is set)
sudo ./install.sh -n

# Restart after code changes
./install.sh -b && sudo systemctl restart spine-web

# Accounts (the operator creates them; SPINE_REGISTRATION=open lets people sign up; =approval lets them ask and waits for the operator)
cd server && npm run cli -- create-user you@example.com      # prints a password once
cd server && npm run cli -- set-password you@example.com     # an account with no vault only; ends that user's sessions
cd server && npm run cli -- reset-link you@example.com       # one-time link; works with no mailer
cd server && npm run cli -- approve-user you@example.com      # an account waiting under SPINE_REGISTRATION=approval; list-users marks it
cd server && npm run cli -- allow-signup you@example.com [--days=14]  # the same, before they ask: approved when they confirm the address (needs a mailer); allowed-signups, allow-signup-remove
cd server && npm run cli -- disable-2fa you@example.com      # lost phone and recovery codes
cd server && npm run cli -- delete-user you@example.com      # shows what it would remove; --yes to do it
cd server && npm run cli -- list-users
cd server && npm run cli -- open-app <client_id>             # opens a clinic app that waits for review, as the support job would
cd server && npm run cli -- give-app <client_id> you@example.com  # gives a clinic app whose developer's account was deleted to another account, as the support job would
cd server && npm run cli -- clinic-month-paid <client_id>     # the month a clinic app's last billing ended without was paid another way: billing can be set up again
cd server && npm run cli -- sandbox-people                   # a test copy only (SPINE_DOMAIN unset, localhost, 127.0.0.1, [::1], or a name under .localhost or .test, and every account under .test or .localhost): invented people to try a clinic app with
cd server && npm run cli -- old-billing                       # counts what the billing Spine ran itself left unfinished in this database, and the founding places sold (docs/billing.md, "Upgrading")
cd server && npm run cli -- usage [--month=YYYY-MM] [--top=N]  # what each account used (AI cost estimate, questions, translation, links, storage) and how near the hidden ceilings
cd server && npm run cli -- check-vault [--restore] [--record] [--server-stopped]  # the vault's sealed objects checked against the checksum kept when stored, with what the backup holds of a damaged one (SECURITY.md S-159)

# Install and build (npm workspaces: one install at the root; core is built first because server and web use it)
npm ci && npm run build

# Tests (core: the units; server: the tests that drive the composed app; the tests run on core's source, not its build)
npm test -w spine-core
npm test -w spine-server
npm run test:accounts -w spine-server   # the server's own tests on the accounts-only database (M-37); core has one too
npm run test:shim -w spine-server       # the same on the WebAssembly SQLite the browser uses; core has one too
npm run test:postgres -w spine-server   # the accounts' tests on the Postgres adapter, over PGlite (Postgres in WebAssembly)
npm run test:coverage -w spine-server

# The checks CI runs (tests, typecheck, dependency audit, gitleaks, semgrep): needs `brew install gitleaks semgrep` for `scan`
./scripts/check.sh [server|web|repro|scan|browser|all]

# What a running host looks like (modes, ports, units, space, a restore drill; reads only): on the host, or `outside <domain>` for TLS and headers
./scripts/host-report.sh [inside | outside <host>...]
```

## Architecture

What it must do (the `FR-`, `TR-` and `CR-` IDs cited around the repo): [docs/requirements.md](docs/requirements.md). Target architecture, trust boundaries, interfaces/adapters and the migration path: [ARCHITECTURE.md](ARCHITECTURE.md). Security principles, current controls and known gaps: [SECURITY.md](SECURITY.md) — read it before touching routing, auth, share links, storage, providers or static serving.

**The sections below describe what runs today:** multi-user with local accounts (CLI or open signup with email verification), a store interface (SQLite; Postgres too for the server's accounts), an LLM interface with Anthropic and Vertex adapters, a mailer interface (`none`, `brevo`, and `outbox` for a test copy). It runs on one small machine (a Raspberry Pi is enough), on one VM or on Cloud Run (`deploy/`); the public service is on Cloud Run.

**Request flow:** records: page → core (Web Worker) → `LocalApp` → route → store → SQLite in WebAssembly, on the device. Accounts, the vault, shares and the relay's pass: browser → nginx (TLS) → Fastify (port 3000) → the accounts database and `data/vault/`. Model calls: core → relay → provider.

**Ingestion flow** (a photo skips `rasterize.ts` and the text reader: `photo.ts` makes it an upright PNG page and the model parser reads it, and it is accepted only with `SPINE_MULTIMODAL_ENABLED`): Upload → `source-files.ts` keeps the original as a file in the device's store (saved to the vault sealed) → `pipeline.ts` (fire-and-forget) → `rasterize.ts` (PDF→PNG) → `pdf-text.ts` (PDF.js text layer) → `continuation.ts` (Claude Haiku, per page pair) → SQLite as pages and unread documents (`needs_reading`), held back until the owner confirms the grouping → on confirm, `read-upload.ts`: `extraction.ts` (Claude Haiku, per logical doc) → `grounding.ts` (bbox matching) → stamps and signatures → the documents appear

**PDF text layer** (`ingestion/pdf-text.ts`): PDF.js, in the device's core, returns per-page paragraph elements with bounding boxes in PDF points. There is no sidecar any more; what the retired Python/Unstructured one offered is in `docs/sidecar.md`.

**AI model:** configuration, not code. `SPINE_LLM_PROVIDER` (`anthropic` | `vertex`) and `SPINE_LLM_MODEL`, defaulting to `claude-haiku-4-5-20251001` for both continuation detection and field extraction. Everything provider-specific is behind the LLM interface in `core/src/llm/`, which knows one provider, `relay` (a device's); `anthropic` and `vertex` are the relay service's, in `server/src/llm/adapters/`, registered by `server/src/providers.ts`. **No model vendor's package may be imported outside the adapters (`server/src/llm/adapters/`, `server/src/embedding/adapters/`), and `core` imports no native library at all** (`boundary.test.ts`).

## Where the details are

| To change | Read |
|---|---|
| A screen or a flow: who it is for and why | [docs/user-stories.md](docs/user-stories.md) (profiles and stories), then [docs/scenarios.md](docs/scenarios.md) |
| How a screen looks and reads: colours, type, shapes, drawings, words | [docs/design.md](docs/design.md) |
| Anything: where the code runs, trust boundaries | [ARCHITECTURE.md](ARCHITECTURE.md) and its detail pages in [docs/architecture/](docs/architecture/README.md) |
| Routing, auth, share links, storage, providers, static serving | [SECURITY.md](SECURITY.md): the principles and the checklist at its end |
| The store, SQL, schema, sync | [docs/design-decisions.md](docs/design-decisions.md#records-and-the-store) |
| Reading an upload: parser, pipeline, grouping, what the owner edits | [docs/design-decisions.md](docs/design-decisions.md#reading-an-upload) |
| A model call, the relay, a provider | [docs/design-decisions.md](docs/design-decisions.md#models-and-the-relay) and [docs/relay.md](docs/relay.md) |
| Share links | [docs/design-decisions.md](docs/design-decisions.md#sharing) |
| The chat and its tools | [docs/design-decisions.md](docs/design-decisions.md#the-assistant) |
| Sign-in, sessions, two-factor, passkeys | [docs/design-decisions.md](docs/design-decisions.md#accounts-and-sign-in) |
| Profiles, family, the emergency card | [docs/design-decisions.md](docs/design-decisions.md#people-family-and-the-emergency-card) |
| Doctors on Spine: practices, connections, conversations | [docs/doctors.md](docs/doctors.md) |
| A clinic's app: "Sign in with Spine", visits, appointment links, the route description, the documentation MCP server, what an app uses | [docs/integrations.md](docs/integrations.md) |
| A clinic's own records kept sealed for its app | [docs/clinic-backbone.md](docs/clinic-backbone.md) |
| The device core, the vault, native tools | [docs/design-decisions.md](docs/design-decisions.md#the-device-and-the-vault) and [docs/crypto-design.md](docs/crypto-design.md) |
| A setting | [docs/configuration.md](docs/configuration.md) |
| Opening sign-up to anyone: limits, floods, what is missing | [docs/open-registration.md](docs/open-registration.md) |
| Where a file belongs | [docs/structure-rules.md](docs/structure-rules.md) |

## Rules the code depends on

Each is explained in [docs/design-decisions.md](docs/design-decisions.md). A test fails when most of them are broken, but not all: follow every one, whether or not a test would notice.

- All data access goes through `getStore()`; no SQL and no `better-sqlite3` outside `core/src/store/` (its `sqlite/` and `postgres/`). Every repository method takes the acting user's id first.
- A new table carries `user_id`, a new query lists explicit columns (never `SELECT *`), and a new table of records is added to `REPLICATED` in `store/sync.ts`.
- Every new query over the owner's documents uses `VISIBLE` (`store/sqlite/visibility.ts`).
- A schema change other than a new defaulted column needs an empty database; there is no migration runner.
- No model vendor's package outside `server/src/llm/adapters/` and `server/src/embedding/adapters/`, and `core` imports no native library.
- Only `server/src/billing/` calls the billing service or imports its client (`web/src/checkout.ts` imports the client's browser part, which opens the payment page); its address is a setting and written nowhere in the code, no code names a payment, invoicing or tax provider, and a limit reads Spine's own copy of the plan (S15, S16).
- A new path to a model goes through the relay, which counts it; a new agent tool is `read` (or returns a proposal) and respects the share `Scope`.
- A new share-copy column or table is named in `store/slice-policy.ts`; a scope is validated only in `share-scope.ts`.
- A new screen string needs an entry in `ro.json`, `fr.json` and `de.json`, and one a share's reader meets (a file `ShareRouter.tsx` imports) in `it.json` and `es.json` too; a changed legal text raises its version.
- `startSession` is called only by the sign-in steps (`second-factor.test.ts`).
- A fix comes with a test that fails without it; structure follows `docs/structure-rules.md`.

## Tests

`npm test` runs the suite; `npm run test:coverage -w spine-server` reports coverage of the server's code and the core's through its tests, and fails below the thresholds in `server/vitest.config.ts`. **`npm run test:integration`** (server/) runs the flows against the real model in `.env` and poppler (`src/__integration__/`, `*.it.ts`, `docs/testing.md`): it is never part of `npm test` (which blanks the provider key so a unit test cannot call a model), forces an in-memory database, a temporary data directory and no mailer, and asserts what must hold whatever the model says. After changing a prompt, a tool, the pipeline or the model, run the flows the change concerns (`npm run test:integration -- src/__integration__/<flow>.it.ts`); the whole suite takes some twenty minutes and some $6 to $7 of real model calls (docs/testing.md, "What the checks cost") and is run once before a pull request to `main`, not before every deploy and not for each commit. When a flow fails and the unit tests pass, add a unit test for the real state first. A new user-facing flow needs a scenario in `docs/scenarios.md` and, if it depends on what a model returns, an integration flow.

Intentionally uncovered (integration tests would need real PDFs or live provider credentials):
- `rasterize.ts` — PDF rasterizer
- the `invoke` paths in `llm/adapters/*` — they need live provider credentials. Their configuration refusals (missing endpoint/region/project, stray Google API key) are covered, and the interface is tested through fake task clients built with `RunnableLambda.from`, not a mocked vendor SDK
