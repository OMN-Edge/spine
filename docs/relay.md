# The relay for model calls

A device (the browser) reads documents itself, so it is the one that sends text and page images to the model. It cannot hold Spine's provider credential, so it sends those calls to a small service, the relay, which holds the credential and runs them through the provider adapter you configured (Vertex or Anthropic; a new provider is one adapter file in `server/src/llm/adapters/`). The device speaks a neutral protocol (`core/src/relay/protocol.ts`): a task name and messages in, a parsed result, a message or a stream of chunks out, and texts to vectors for embeddings. This page says what the relay does and does not do, how to deploy it, and what the operator must still do in the cloud console. The security entry is [SECURITY.md](../SECURITY.md) **M-35**.

## What it is

`server/src/relay/` in this repository, started with `node dist/relay/main.js` (`relay.Dockerfile`). It is configured by the environment only. The Spine server reads some of the same names (to tell devices which models are offered and whether features are on) but calls no model itself:

| Variable | What it is |
| --- | --- |
| `SPINE_RELAY_SECRET` | At least 32 random characters, the same on the relay and on the Spine server. Signs the passes the server gives devices. |
| `SPINE_LLM_PROVIDER` | `vertex` or `anthropic`: the provider the relay calls, with that adapter's own settings (`ANTHROPIC_API_KEY`, or the Vertex ones below). Not `relay`. |
| `SPINE_LLM_ENDPOINT`, `SPINE_LLM_REGION`, `SPINE_LLM_PROJECT` | For Vertex: stated, never defaulted; residency is a property of the endpoint (e.g. `aiplatform.eu.rep.googleapis.com`, `eu`). |
| `SPINE_LLM_MODEL`, `SPINE_LLM_MODELS` | `SPINE_LLM_MODEL` is the model the relay answers with until the AI page of the admin chooses one for the provider (below). `SPINE_LLM_MODELS`: other models a request may name (`id` or `id=Label`; `id|region=Label` for a model that is served in another region); anything else is refused. Nobody is offered a choice: the picker on "Read again" was removed. |
| `SPINE_EMBEDDINGS=vertex`, `SPINE_EMBEDDING_MODEL`, `_REGION`, `_PROJECT`, `_ENDPOINT` | The embedding model, if used: the relay's embedder, whichever adapter that is. |
| `SPINE_RELAY_ORIGIN` | The address the app is served from (`https://spine.example`), the only origin the browser may call the relay from. |
| `SPINE_RELAY_DAILY_CALLS` | Calls one account may make a day (default 500), **where billing is off**: with plans on (`SPINE_BILLING=on`, the relay given the gate) an account's calls are limited by its plan's pages and the monthly ceiling in euros (docs/billing.md), not by a count of calls, which also counts every small call around reading. What bounds a burst of an account's calls is then the relay's cap of 24 running at once for one account in a process (all of an owner's share links have another 24 between them) (answered 429 `too_many_at_once`), and a call that failed after the provider worked on it is charged what it cost. A share link and a demo keep theirs. Counted in the store (`SPINE_STORE`, below). For this and the three rows below, a whole number; 0 means none, there is no unlimited, and anything else gives the default. The relay logs the four when it starts. |
| `SPINE_RELAY_DEMO_DAILY_CALLS`, `SPINE_RELAY_DEMO_TOTAL_DAILY_CALLS` | For the demo's uploads, which the Spine server gives passes for only with `SPINE_DEMO_UPLOADS=on`: calls one visitor's address may make a day (default 40) and calls every visitor of the demo together may make a day (default 400), the bound on what people with no account cost. The address reaches the relay only as a keyed hash. `0` allows none (SECURITY.md **M-39**). |
| `SPINE_RELAY_SHARE_MAX_KB` | The largest request a share link's pass may send, in KB (default 512), refused before it is counted. A demo's pass runs only the calls that read an upload, and a share's only translating, asking and searching |
| `SPINE_RELAY_SHARE_DAILY_CALLS` | Calls one share link may make a day, for what its recipient translates, asks or searches (default 200), counted apart from the owner's account. A share's pass runs only those calls. |
| `SPINE_RELAY_RECEIPT_KEY` | The key the relay signs the receipt of a translation with (an Ed25519 seed, base64url; below and SECURITY.md **M-56**). Its public half is the server's `SPINE_RECEIPT_KEYS`. `install.sh -e` writes both, and `npm run cli -w spine-server -- receipt-key` makes a pair. A secret: on Cloud Run, a Secret Manager secret. Unset: translations are answered with no receipt, and a share's reader's translation is not kept. The relay logs the key's id and public half when it starts. |
| `SPINE_STORE`, `DATA_DIR`, `SPINE_DB_PATH` | The store the relay counts in, chosen as the server's is. With plans on (`SPINE_BILLING=on`) it has to be the server's own accounts database: the relay reads each account's plan there and writes what the account used (`ai_usage`, `ai_seen`), and refuses an account it does not find (SECURITY.md **S-64**). On Postgres give it a login of its own, made by `npm run cli -- relay-login` with the password on standard input (`spine_relay`, **S-143**). With plans off it records only a number of calls a day (table `model_usage`), so the relay may share the server's database, have one of its own on a volume, or set `SPINE_DB_PATH=:memory:` to count in the process (**run one instance** then). The SQLite adapter is a file, so instances that share a count must share the file; with `SPINE_STORE=postgres` and `SPINE_DATABASE_URL` (the server's own database, or another) any number of instances share it. |
| `SPINE_RELAY_PORT`, `PORT` | The port to listen on: `SPINE_RELAY_PORT` if set, else `PORT` (Cloud Run sets it), else 8080. Beside the server, whose `.env` sets `PORT` for itself, the first is what counts. |
| `SPINE_RELAY_HOST` | The interface to listen on (default `0.0.0.0`, which Cloud Run needs). `127.0.0.1` beside the server, behind the proxy. |

The Spine server needs `SPINE_RELAY_URL` (the relay's https address) and `SPINE_RELAY_SECRET`. Without them a device cannot call a model and says so. Docker Compose passes `SPINE_RELAY_URL` to the proxy so the page's content security policy allows it (`nginx/spine.conf` gets it from `install.sh -n`).

## What it does and does not do

- It reads the pass and four optional headers ([below](#the-headers-a-request-may-carry)). A call's body may carry `max_tokens`, the room the device wants the answer to have (a short document's reading needs less than the task's cap): the adapter runs the call with the lower of that and its own cap, so a device can make a call cheaper and never dearer. It checks the pass, the path (one of Spine's tasks or the embedding call), the shape of the body, that the model is one it offers, the size, and the day's allowance or the account's plan ([what it refuses](#what-it-refuses-and-how-a-failure-is-said)); then it runs the task through its provider adapter with its own credential. A tool the device names is a declaration given to the model, never run by the relay. Nothing else of the device's goes on.
- It **stores no content and logs none**. What it keeps is counts (the `SPINE_STORE` row above); what it writes down of a call is its task, model, status, sizes and time ([the log](#what-the-log-holds)).
- It **signs a receipt for each translation** it answers, when the device sent `x-spine-salt` (a random value per call) and the relay has a key: the answer is `{ result, receipt }`. The receipt names the task (`translation` or `titles`), the model the request named and the one that answered, whose pass it was (`share:<id>` or the account), the time, and two digests salted with the device's value, of the request (the task, the model, each message's kind and text) and of the result (`core/src/relay/receipt.ts`). It keeps nothing of either: the digests are made, signed and sent with the answer. A kept translation is then checked by whoever uses it against its own text (SECURITY.md **M-56**).
- It **can see** everything that passes through it, in plaintext. Say "does not store or log content" in product text, never "cannot see". An enclave relay with attestation (Google Cloud Confidential Space) would remove that and is a later step.

### The headers a request may carry

Besides the pass (`authorization`), a device may send four headers. One whose shape is not the expected one is ignored, and none is logged.

| Header | What it is | What it is for |
| --- | --- | --- |
| `x-spine-work` | A random id the device gives every call of one piece of work (a chat question, a document's translation into a language) | The plan counts the work once, however many calls it takes |
| `x-spine-pages` | How many pages the call reads or translates | The plan's count of pages; without it the number is guessed from the size of the request |
| `x-spine-reads` | Which pages of which upload the call reads: the upload's key and the page numbers (`<key>:1-3,5`) | The plan charges a page of an upload once, however many times it is read again |
| `x-spine-salt` | A random value for each call of a translation | The relay salts the receipt's digests with it; without it there is no receipt |

The first three matter only where plans are on (`server/src/plans/gate.ts`).

### What the log holds

A call that ran writes one line of JSON:

- always `time`, `task`, `model` (the one the request named, or `default`; for embeddings, the embedder's id), `status`, `bytes_in` (the size of the request) and `ms` (how long it took);
- `tokens_in`, `tokens_out` and `finish` (the provider's reason the answer ended), when the provider said them with its answer;
- `provider_status`, the provider's own status, when it failed and gave one;
- for an answer that could not be read, `code` (`incomplete`), `finish`, `longest` (below) and the `max_tokens` the device asked for.

A call the device gave up on (a page closed or reloaded) has the status 499. A call turned away before it ran has `time`, `task`, `status`, `ms` and the `code` of the refusal where it has one. A request that is not one of the relay's calls, or whose body it cannot use, has no line.

At startup the line `relay ready` says the provider, model, endpoint and region it will call, the embeddings' endpoint and region, and the four daily allowances. No line of a call says whose it was. Where plans are on, one warning does name an account: `fair_use_watch`, with the account's id, its plan and the ceiling it is near or what its AI use cost.

### What it refuses, and how a failure is said

An error is `{ error, code }` with a status; some have no `code`. Before the call runs:

| Status | `code` | When |
| --- | --- | --- |
| 400, 404 | | Not a call the relay makes, a body of the wrong shape, a model that is not offered, or embeddings that are not set up |
| 401 | | No valid pass, or one past its time |
| 402 | `plan_required`, `allowance_used`, `fair_use` | The account's plan does not include the task, has none of it left, or the account is past a fair-use ceiling |
| 402 | `help_rests`, `desk_rests` | The month's ceiling for the assistant's help, or for the support desk's calls, is reached |
| 403 | `task_not_for_share`, `task_not_for_demo`, `task_not_for_operator` | This kind of pass does not run this task |
| 403 | `not_support` | A support desk call from someone who does not hold the support key |
| 413 | `too_large` | The request is over 32 MB, over `SPINE_RELAY_SHARE_MAX_KB` for a share's pass, or, for the translation of a list (`titles`), over 24 KB or of a length it does not state |
| 429 | | The day's allowance of calls is used up |
| 429 | `too_many_at_once` | The account, or an owner's share links together, already has 24 calls running in this process |

After the provider was asked, the code says whether asking again can help:

| Status | `code` | What happened | Asking again |
| --- | --- | --- | --- |
| 422 | `blocked` | The model refused these words | Does not help |
| 502 | `rejected` | The provider turned the request down | Does not help |
| 502 | `incomplete` | An answer came and could not be read as what was asked (cut at its token cap, mostly) | Waiting does not help; the device may ask again at once (below) |
| 503 | `unavailable` | No answer, a timeout, or a 5xx or a 429 of the provider's | The device tries again later (`core/src/llm/availability.ts`) |

A provider's own error text is not passed back or logged, because it may quote what was sent. An `incomplete` answer carries `finish` and `longest`, how many characters the longest piece of text in it has. That number is measured in memory (`longestText`, `server/src/llm/usage.ts`) and is the only thing taken from the answer's text, in the reply or the log: the device tells from it an answer that ran away (one string repeated to the cap) from one that was only long, and asks again with more room only for the second (`core/src/llm/answer-room.ts`).

A call still running after fifteen seconds is answered 200 then, and kept open with a space now and then, because Safari drops a request that hears nothing for about a minute. If it then fails, the body is `{ error, code, status }`, with the status it would have had. A streamed answer gets an empty line at once and every eight seconds. A streamed answer that fails says so in its last line.

## Deploying on Cloud Run

```bash
gcloud run deploy spine-relay \
  --image europe-west4-docker.pkg.dev/PROJECT/spine/spine-relay:TAG --region europe-west4 \
  --service-account spine-relay@PROJECT.iam.gserviceaccount.com \
  --max-instances 1 --min-instances 0 --concurrency 20 --timeout 300 \
  --allow-unauthenticated \
  --set-env-vars SPINE_LLM_PROVIDER=vertex,SPINE_LLM_ENDPOINT=aiplatform.eu.rep.googleapis.com,SPINE_LLM_REGION=eu,SPINE_LLM_PROJECT=PROJECT,SPINE_LLM_MODEL=gemini-3.8-flash,SPINE_RELAY_ORIGIN=https://spine.example \
  --set-secrets SPINE_RELAY_SECRET=spine-relay-secret:latest
```

The image is the one `relay.Dockerfile` builds; `deploy/cloud-run/cloudbuild.yaml` builds and pushes it with the server's ([deploy-cloud-run.md](deploy-cloud-run.md)). Do not deploy with `--source .`: that builds `Dockerfile`, which is the server. Notes:

- **Unauthenticated at the platform level**: the pass is the authentication; Cloud Run's own IAM check would stop a browser. The service account has only the Vertex AI User role.
- **One instance** while the store is `:memory:` (the image's default): raise `--max-instances` only after the count is in a store every instance reaches.
- **Region**: an EU region for the service itself, as the requirements say. Request logging is metadata only; do not enable request-body logging.
- Put the service's address in `SPINE_RELAY_URL` on the Spine server and in `SPINE_RELAY_ORIGIN`'s counterpart: the relay allows the app's origin, and the app's content security policy allows the relay's.

## On the same machine as the server

The browser calls the relay at an origin with no path, so beside the server it needs a hostname of its own (`relay.spine.example`), pointed at the same machine. Its settings come from two files: the server's `.env` for what both read (`SPINE_RELAY_SECRET`, the models, the feature switches), then `relay.env` ([relay.env.example](../relay.env.example)) for the provider's credential, which the server process never gets. The eight secrets only the server uses (`SESSION_SECRET`, `SPINE_OIDC_SECRET`, `BREVO_API_KEY`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `BILLYOU_API_KEY`, `ANAF_CLIENT_SECRET` and `SPINE_EFACTURA_KEY`) are taken out of the relay's environment (the unit's `UnsetEnvironment`, Compose's empty values), and the relay logs a warning at start if one is still there. In `.env`: `SPINE_RELAY_DOMAIN=relay.spine.example` and `SPINE_RELAY_URL=https://relay.spine.example`. `install.sh -e` writes all of it, given a domain and a provider key.

- **Docker Compose:** the `relay` service of `compose.yaml`, started with the profile (`COMPOSE_PROFILES=relay` in `.env`). Caddy serves the relay's name as a second address of the site and gets its certificate; the relay has the server's `data` volume and reads its database, so plans are found where it asks (SECURITY.md **S-64**); with `SPINE_STORE=postgres` set `SPINE_RELAY_DATA=relay-data` in `.env`, and it has an empty volume of its own and no way to the vault's files.
- **systemd and nginx:** `sudo ./install.sh -r` installs `spine-relay` (`systemd/spine-relay.service`: `127.0.0.1:8080` unless `SPINE_RELAY_PORT` in `.env` says otherwise, because another app may hold 8080 (`EADDRINUSE` in `journalctl -u spine-relay`); the relay opens the server's own database in `data/`, so plans are found where it asks; with `SPINE_STORE=postgres`, `install.sh -r` gives it `relay-data/` instead, since it reaches the database over the network), and `sudo ./install.sh -n` adds the relay's site (`nginx/spine-relay.conf`) and its certificate when `SPINE_RELAY_DOMAIN` is set.

Check it with `curl -f https://relay.spine.example/healthz` (a 200) and, in the relay's log, the `relay ready` line. The relay still sees the plaintext of what it runs; on the same machine, whoever operates it operates both (SECURITY.md **M-35**).

## Before the first real user (the operator's, in the Google Cloud console)

From the requirements, "Vertex AI zero-retention setup": disable data caching on the project; request the abuse-monitoring exception (prompt logging); leave request-response logging disabled; no Grounding with Google Search or Maps; regional EU endpoints only; test the model on handwritten pages (Gemini Pro as a fallback for low-confidence pages). None of that is done by code in this repository.

## The model of each provider, from the admin page

The AI page of the admin (`/admin/ai`, administrators only) chooses the model each provider answers with, and shows what the relay runs. A choice is kept in the database (`operator_settings`, `llm.model.<provider>`) and the relay reads it again every half minute, so it needs no release and no restart; with none, `SPINE_LLM_MODEL` stands. **The relay has to share the accounts database with the server** (it does where plans are on, `SPINE_BILLING=on`, for the gate): a relay with a store of its own never sees the choice, and the page shows what it runs (`chosen: false`). Which provider the relay calls stays `SPINE_LLM_PROVIDER`: a provider's credentials are the relay's environment, and a page does not change those.

**Saving checks the provider.** The server cannot look at the relay's environment (it is never given the credentials), so it asks the relay: `POST /v1/check`, which only the server's own pass answers (`operator:check`, made with `SPINE_RELAY_SECRET`, valid a minute, no account's, and refused on every task). With a provider and a model the relay builds that provider's client, which refuses a missing key, project, endpoint or region (or a stray Google API key) in the adapter's own words, and then makes one small call, to see that the credential is accepted and the model exists; a model that answers in a form that cannot be read still answered. A provider's error is never passed on (it may quote what was sent): only that it refused, and with which status. The model is saved only if both pass; otherwise the page says what is missing and nothing changes. A device that started before a change and still names the environment's default is answered with the chosen model, and the price of a call is the chosen model's.

**Prices.** What each model in use costs is read from the providers' public price pages every day (`plans/price-fetch.ts`, the job `reading the model prices`) and on "Fetch prices now": Anthropic's markdown table, and Google's HTML page, whose first table is the standard one, whose **non-global** column is the one that applies (Spine refuses the global endpoint, so a request is handled in the region stated), and whose rows may carry a window ("through" or "starting" a date): the one in force today is taken. Dollars are turned into euros at the National Bank's rate of the day. The result is only a **proposal**: the page shows it beside the price in use and an administrator applies one (`prices.models.<model>` of the `fair_use` setting), because the euro ceilings are made of these prices; the operator is told by mail once when a page names a price that differs by more than half a percent. **Where a page's layout gives the parser nothing** for a model in use, the relay's own model reads it: the server sends the relay a few thousand characters of the page around where it names the model (`excerptFor`), on the operator's route (`/v1/check` with `prices`, the server's pass only), and the relay asks its model for the standard, non-global price in force that day, as JSON (`relay/price-reader.ts`). A price it reads is proposed only where both its numbers are written on the page next to the model's name (`mentions`); one that is not is said as a problem and dropped. Such a proposal is marked "read by the model" on the page, and is applied by an administrator like any other. Read this way against the real pages and model (2026-11-23), it gave the parser's own prices for Gemini 3.5 Flash, 3.7 Flash (the introductory price of the day), 3.5 Flash-Lite, Claude Haiku 4.5 and Opus 5.5.
