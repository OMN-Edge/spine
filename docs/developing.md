# Developing Spine

From a clone to a change that passes the checks. To run an instance for real, see [setup.md](setup.md); to know what a change is judged against, read the documents under "Read first" below.

## Set up

You need Node.js 22 or later and `git`. Two more tools are for the checks only: poppler, without which the tests that read a PDF are skipped, and Google Chrome, for the checks in a real browser.

The code is five npm workspaces (packages that share one install): `core`, `billing/client`, `billing/service`, `server` and `web`. [Where things are](#where-things-are) says what each holds.

```bash
git clone <your repository URL> spine && cd spine
npm ci                  # one install at the root for all the workspaces
SPINE_DOMAIN=localhost ./install.sh -e   # writes .env with generated secrets; an existing file is left alone
npm run build           # core first (the others use its output), then the two packages, the server and the web app
```

`-e` needs a domain name and takes `localhost` for local work. The relay is the small service that passes the app's model calls to a provider. Its settings (`SPINE_RELAY_URL`, `SPINE_RELAY_SECRET`, and the provider key on the relay) are only needed for what a model does, such as reading a document or answering a question; everything else works without them. See [relay.md](relay.md) for a relay on your own machine.

## Run it

Two terminals:

```bash
cd server && npm run dev    # Fastify on port 3000, restarted when a file changes; reads ../.env
cd web && npm run dev       # Vite; sends /api and /share to port 3000
```

Open the address Vite prints. Create an account first (`cd server && npm run cli -- create-user you@example.com`, which prints a password once), or use the demo on the front page, which needs no account. Records are made and kept by the core, which runs in the browser, so changes to `core/` show there after a reload of the page. The server uses the core's build: run `npm run build:core` at the root for it to see them. Changes to `server/` restart the server.

## Check a change

| Command | When |
|---|---|
| `npm test -w spine-core`, `-w billing-client`, `-w billing-service`, `-w spine-server`, `-w spine-web` | Every change, for the workspaces it touched; `npm test` at the root runs all five. No model is ever called |
| `npm run typecheck -w spine-core -w billing-client -w billing-service -w spine-server` | Every change. The web app is type-checked by its build |
| `./scripts/check.sh all` | Before you send it: tests, typecheck, builds, dependency audit, gitleaks (secrets) and semgrep (faults in the code); `brew install gitleaks semgrep` for the last two. CI runs these, the browser checks (`./scripts/check.sh browser`) and a check that the web app builds to the same files twice (`./scripts/check.sh repro`) |
| `cd web && npm run check:browser && npm run check:webkit && npm run check:app` | A change to the device, the vault, sync, sharing or anything structural; needs `npm run build` first, Chrome, and for `check:webkit` WebKit (`npx playwright-core install webkit`, once) |
| `npm run test:integration -w spine-server` | After changing a prompt, a tool, the pipeline or the model; it calls the real model in `.env` |

[testing.md](testing.md) says what each check answers and which file holds which test.

## Read first

1. [ARCHITECTURE.md](../ARCHITECTURE.md): where the code runs, the trust boundaries, and the detail pages under [architecture/](architecture/README.md) for the store, the model, the pipeline and the data.
2. [SECURITY.md](../SECURITY.md): the numbered principles. A change is judged against them and the checklist at the end. Read it before touching routing, auth, share links, storage, providers or static serving.
3. [structure-rules.md](structure-rules.md): what "clean" means, as rules a test checks.
4. [design-decisions.md](design-decisions.md): the decisions the code depends on, by area. Read the entry for the area you are changing.
5. [configuration.md](configuration.md): every environment variable and what it does.

## Where things are

`core/` is everything the device's core runs, and the server's tests too; `server/` is only what the server runs; `web/` is the React app and the device's host for the core. `billing/` is billing as a service of its own (payments, invoices, ANAF's e-Factura), which Spine's server reaches through `billing-client` alone (docs/billing-service.md). The directory-by-directory layout is in [CLAUDE.md](../CLAUDE.md#repo-layout).

## Habits that keep the documents true

[CONTRIBUTING.md](../CONTRIBUTING.md) lists them. The short form: a sentence is a claim, so change the sentence in the same commit as the behaviour; a screen string needs its three translations (five where the reader of a share meets it); a changed legal text needs a raised version; a fix comes with a test that fails without it.
