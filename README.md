# <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/mark-dark.svg"><img src="docs/images/mark-light.svg" alt="" width="28" height="28"></picture> Spine

Spine is an archive for a person's medical documents. It reads the PDFs, scans and photos you give it, puts them in order by date, and lets you share a chosen part with a doctor through a link. The records are encrypted on your device, and the server stores them without being able to read them.

[![CI](https://github.com/OMN-Edge/spine/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/OMN-Edge/spine/actions/workflows/ci.yml?query=branch%3Amain) [![Licence: AGPL-3.0-only](https://img.shields.io/badge/licence-AGPL--3.0--only-blue)](LICENSE)

[Try the demo](https://spinevault.eu/demo) (invented records, no account, nothing saved) · [The service](https://spinevault.eu), which runs this code · [Documentation](#documentation)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/timeline-dark.png">
  <img src="docs/images/timeline-light.png" alt="The timeline: one card for each document, newest first, with its type, date, clinic and a one-line summary. The records are the demo's and are invented.">
</picture>

## What it does

Spine is not medical software. It keeps and organises documents; it does not diagnose and gives no medical advice.

**It reads what you upload.**

- You upload PDFs, scans, Word documents and text files, and photos where the operator has allowed page images to be sent to the model.
- A PDF that holds several documents is split into them. Each is read for its date, provider, type, a summary, its fields and its lab values.
- Extracted values are matched to their place on the page, so you can check each against the scan and correct what the AI got wrong.
- Documents that belong together (a referral, its tests, the discharge note) are suggested as linked. You confirm them.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/document-dark.png">
  <img src="docs/images/document-light.png" alt="A document: its summary, doctor and connected documents on the left, the scanned page on the right.">
</picture>

**It lets you find things and see them over time.**

- Full-text search over all your documents.
- A lab value drawn over time, against the reference range the lab printed.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/trend-dark.png">
  <img src="docs/images/trend-light.png" alt="One lab test over time: a line chart with the reference range shaded, and under it a table of the values and the document each came from.">
</picture>

**It answers questions about your documents.** The assistant looks things up in your records and answers from them. It changes nothing by itself: asked to act (add a note, make a share link), it prepares the change and you confirm it.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/chat-dark.png">
  <img src="docs/images/chat-light.png" alt="The assistant, asked how a lab value changed: it lists the four values with their dates and leaves what they mean to the doctor.">
</picture>

**It shares a part, for a time.** A share link is read-only, expires, and can be revoked. It covers everything, one tag, the documents you pick, a range of dates or an episode. The reader needs no account, and you can ask to approve each reader first.

**And:**

- Records for several people (a child, a parent), each kept apart, and an emergency card.
- The screens in English, Romanian, French and German; the pages a share's reader sees in Italian and Spanish too; documents translated on request into 45 languages.
- Export of everything as a zip, and restore from it.

## How your records stay yours

Spine cannot open your records: they are encrypted on your device with keys we never have.

"We" is whoever runs the server: the service at spinevault.eu, or you, when you host Spine for others. The server holds the account and sealed pieces of the records. It sees their sizes and times, not what is in them, and it has no route that reads or writes a record. The records open with your master password, with the recovery kit made at sign-up, or with a passkey you set up for it. The operator cannot recover an account.

The one thing to know: when you use an AI feature, the text it needs passes through a relay to the model's provider; the relay does not store or log it. Reading an upload is such a feature, and so are the assistant, translation and the suggested links. A page's image is sent only where the operator has turned that on. The relay is a small service in this repository that holds the provider's key. The relay and the provider both see that text while they handle it, and what the provider keeps is set by its terms with the operator.

One limit comes from Spine being a web app: the operator serves the code that handles your keys, and could serve different code. The build is reproducible, so anyone can compare what a site serves with their own build of the commit it names.

- [docs/key-hierarchy.md](docs/key-hierarchy.md): the keys, and who sees what
- [SECURITY.md](SECURITY.md): the principles, the controls in place and the known gaps
- [docs/threats.md](docs/threats.md): what Spine protects against and what it does not, in plain words
- [docs/relay.md](docs/relay.md): what the relay does, keeps and logs
- [docs/verify-build.md](docs/verify-build.md): checking that a site serves the build of a given commit

## Run your own

The short way is Docker Compose. You need:

- a machine with Docker and its Compose plugin, with ports 80 and 443 open;
- a domain name that points at it, and `relay.<that domain>` too, for the relay;
- an Anthropic API key, for the AI features. Without a model nothing you upload is read.

```bash
git clone https://github.com/OMN-Edge/spine.git && cd spine
SPINE_DOMAIN=spine.example.com ./install.sh -e    # writes .env and relay.env with generated secrets; asks for the API key
docker compose up -d                              # builds and starts the server, the relay, a daily backup and the HTTPS proxy
docker compose exec web node dist/cli.js create-user you@example.com    # prints a password once
```

The proxy (Caddy) gets the Let's Encrypt certificates by itself. [docs/self-host.md](docs/self-host.md) has the rest: what runs, updates, backups, a trial on `localhost`.

Other ways:

- A Raspberry Pi or a Debian server without Docker (`sudo SPINE_DOMAIN=spine.example.com ./install.sh -a`, with systemd and nginx): [docs/setup.md](docs/setup.md)
- Google Cloud: one virtual machine ([docs/deploy-gcp.md](docs/deploy-gcp.md)) or Cloud Run ([docs/deploy-cloud-run.md](docs/deploy-cloud-run.md))

Whoever runs an instance is the controller of the data in it: read [SECURITY.md](SECURITY.md) and [docs/operator-checklist.md](docs/operator-checklist.md) before you put real records on one.

## Work on it

You need Node.js 22 or later and `git`.

```bash
git clone https://github.com/OMN-Edge/spine.git && cd spine
npm ci                                    # one install for all five workspaces
SPINE_DOMAIN=localhost ./install.sh -e    # writes .env with generated secrets
npm run build
npm test                                  # no model is ever called
```

To run it, use two terminals:

```bash
cd server && npm run dev    # the server on port 3000, restarted when a file changes
cd web && npm run dev       # Vite; open the address it prints
```

Create an account with `cd server && npm run cli -- create-user you@example.com`, or use the demo on the front page, which needs none. The AI features need a relay ([docs/relay.md](docs/relay.md)); everything else works without one.

[docs/developing.md](docs/developing.md) says which checks fit which change, and what to read first.

## How it is built

Code runs in three places, and a fourth party runs the model. Only the device holds the records unsealed.

```mermaid
flowchart LR
  D["Your device<br>(the browser)"]
  S["Server"]
  R["Relay"]
  P["Model provider"]
  D -- "sealed records" --> S
  D -- "text of an AI call" --> R
  R --> P
```

| | What it runs | What it can see |
|---|---|---|
| Your device | The app (React) and its core in a Web Worker: reading files, the database (SQLite in WebAssembly), search, the assistant, the keys (libsodium) | Everything of yours |
| Server | Node.js and Fastify: accounts, the vault of sealed objects, sealed shares. Its database is SQLite or Postgres | The account (email, name, language, plan), each sign-in's address and browser, the dates of follow-up reminders, the sizes and times of sealed objects, where a share was opened. No content of a record |
| Relay | A small Node.js service that holds the provider's key and passes model calls on | The content of each AI call as it passes. It keeps counts and logs a call's task, model, status, sizes and time |
| Model provider | Anthropic or Google Vertex AI, as the relay is configured | The content of each AI call |

A share link is a sealed copy of the chosen documents. Its key is the part of the address after the `#`, which a browser does not send to the server.

[ARCHITECTURE.md](ARCHITECTURE.md) has the components, the trust boundaries and the data flows.

## Documentation

**Understand it**

- [ARCHITECTURE.md](ARCHITECTURE.md): where the code runs and the trust boundaries, with detail pages in [docs/architecture/](docs/architecture/README.md)
- [SECURITY.md](SECURITY.md): the principles, the controls, the open gaps, and how to report a vulnerability
- [docs/threats.md](docs/threats.md): what Spine protects against and how that is checked, in plain words
- [docs/key-hierarchy.md](docs/key-hierarchy.md): the keys and who can see what ([docs/crypto-design.md](docs/crypto-design.md) is the build plan)
- [docs/requirements.md](docs/requirements.md): what it must do (the `FR-`, `TR-` and `CR-` IDs cited around the repository)
- [docs/user-stories.md](docs/user-stories.md): who it is for and what brings them to it
- [docs/design-decisions.md](docs/design-decisions.md): the decisions the code depends on, by area

**Run an instance**

- [docs/self-host.md](docs/self-host.md): Docker Compose on one machine, with HTTPS
- [docs/setup.md](docs/setup.md): the full install on a Raspberry Pi or a Debian server
- [docs/deploy-gcp.md](docs/deploy-gcp.md): one virtual machine on Google Cloud
- [docs/deploy-cloud-run.md](docs/deploy-cloud-run.md): Cloud Run, with the accounts in Postgres and the sealed bytes in a bucket
- [docs/relay.md](docs/relay.md): the relay that runs model calls, and how to deploy it
- [docs/deployment-gcp.md](docs/deployment-gcp.md): notes on Vertex AI as the model provider: EU residency and permissions
- [docs/configuration.md](docs/configuration.md): every environment variable
- [docs/operator-checklist.md](docs/operator-checklist.md): what the person who runs an instance must do or confirm, which the software cannot check
- [docs/open-registration.md](docs/open-registration.md): what protects an instance anyone can sign up to, and what does not yet
- [docs/verify-build.md](docs/verify-build.md): checking that a site serves the build of a given commit

**Charge for it**

- [docs/billing.md](docs/billing.md): plans and payment
- [docs/efactura.md](docs/efactura.md): invoices sent to ANAF, the Romanian tax authority

**Change it**

- [docs/developing.md](docs/developing.md): from a clone to a change that passes the checks
- [CONTRIBUTING.md](CONTRIBUTING.md): how to contribute, and the habits that keep the documents true
- [docs/structure-rules.md](docs/structure-rules.md): what "clean" means here, as rules a test checks
- [docs/testing.md](docs/testing.md) and [docs/scenarios.md](docs/scenarios.md): every check, and what tests each user flow
- [docs/design.md](docs/design.md): how a screen looks and reads
- [docs/releasing.md](docs/releasing.md) and [CHANGELOG.md](CHANGELOG.md)

**Legal and compliance**

- [docs/legal/](docs/legal): the privacy notice, the terms and the purpose text a person agrees to
- [docs/compliance/](docs/compliance/README.md): drafts for a lawyer (impact assessment, record of processing, breach procedure)

## Status

Version 1.0.0, a public preview. An existing database gets new tables and columns by itself; a schema change that needs more would be a new major version, since there is no migration runner yet.

Spine is built and tested. Nothing in it has been audited by an independent party, and it claims compliance with no regulation. [SECURITY.md](SECURITY.md) records the reviews done so far: what they found, what is fixed and what is open.

## Reporting a vulnerability

Write to **security@spinevault.eu** with what you found and how to reproduce it. Please do not open a public issue, and do not use a real person's records to show a fault. What to expect is in [SECURITY.md](SECURITY.md#reporting-a-vulnerability).

## Contributing

Issues and pull requests go to this repository on GitHub. [CONTRIBUTING.md](CONTRIBUTING.md) says what a change is judged against; [docs/developing.md](docs/developing.md) is where to start. Samples, fixtures and screenshots use invented records only.

## Licence

GNU Affero General Public License v3.0 only (AGPL-3.0-only): see [LICENSE](LICENSE). If you run a modified version as a network service, you must offer its users the corresponding source. Spine comes without warranty.

## Credits

<details>
<summary>Data and typefaces Spine uses</summary>

Countries in a share link's access log come from the [ip-location-db](https://github.com/sapics/ip-location-db) “user-country” database, in the public domain ([PDDL](https://opendatacommons.org/licenses/pddl/1-0/)), which its maintainers build daily from the regional internet registries' published statistics, the Route Views and RIPE RIS routing archives and operators' geofeeds. Spine downloads it to `data/geoip/` (`server/src/geoip-update.ts`).

The interface is set in [Inter](https://rsms.me/inter/) and, on the pages a visitor reads before an account, [Literata](https://github.com/googlefonts/literata) for headings, both under the [SIL Open Font License 1.1](https://openfontlicense.org), through the `@fontsource` packages; the PDFs Spine makes (a link's paper, the file for an insurer) use Inter's own release files in `web/public/fonts/` (its licence beside them), and a Word or text file turned into a PDF on arrival uses [DejaVu Sans](https://dejavu-fonts.github.io).

</details>
