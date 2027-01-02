# Changelog

1.0.0 is a public preview. From here the numbers mean: the last one, fixes; the middle one, something new; the first one, something to do for whoever runs an instance. An existing database gets new tables and columns by itself at the start; a change that needs more ([docs/design-decisions.md](docs/design-decisions.md#records-and-the-store), "Schema changes") is a new first number. Releases are tags `vX.Y.Z` that match `web/package.json` ([docs/releasing.md](docs/releasing.md)). One line per change a person running or using Spine would notice; the commits say the rest.

## Unreleased

### For whoever runs an instance

- **To do if you sell plans:** payments, invoices, codes and withdrawals moved out of Spine to a billing service of its own, [Onorat](https://onorat.ro) ([docs/billing.md](docs/billing.md), "Setting it up"). With `SPINE_BILLING=on` the server now needs `SPINE_BILLING_URL`, `SPINE_BILLING_KEY` and `SPINE_BILLING_EVENTS_SECRET` and does not start without them; the settings of Stripe, Billyou and e-Factura are read by nothing, and a server that still has one says so at start-up. Take their secrets off the machine. The hourly job needs the same three. Then run `sudo ./install.sh -n` again (or `docker compose up -d`): the payment page opens over the app's only where the proxy's content security policy names the billing service, and until then the tab goes to that page instead.
- On the billing service's dashboard, save where buyers withdraw (`https://<your domain>/account`) and the address they write to, and set each product to be sold to people only: its payment page and invoices then say so.
- The operator's pages for invoices, codes, withdrawals, products, the company and VAT are gone: they are on the billing service's dashboard. The billing job at Spine shows who has which plan, and `npm run cli -- invoices` is gone.
- **To do before you upgrade, if you sold plans:** end the subscriptions at Stripe, let the invoices finish and export them, and decide the open withdrawals: the new version goes on with none of them. Afterwards `npm run cli -- old-billing` counts what is still unfinished and the founding places sold, which are taken off the 500 on the billing service. The steps, and the settings to add and remove by name, are in [docs/billing.md](docs/billing.md), "Upgrading from the billing Spine ran itself".
- A plan bought before this keeps what it gives until the end Spine knows of and does not renew; one whose payment was owed is over. Neither stops its account from being deleted. The tables of the old billing stay in an existing database, since invoices must be kept.
- **Everyone is asked to agree again** at their next sign-in: the privacy notice, the terms and the refund policy say who takes the payment and keeps the invoices now, and how long an invoice is kept (five years in Romania, not ten) (`HEALTH_CONSENT_VERSION` and `TERMS_VERSION` are 2027-01-01).


- Keeping clinics' records can be sold, to the developers of clinic apps: add the plan `clinics`, billed by use, and the products `clinic_small`, `clinic_medium`, `clinic_large` and `clinic_storage` on the billing service, each with a price ([docs/billing.md](docs/billing.md#clinics)). Until all are there nothing is asked of anyone. From that day every open app has three free months. Two tables (`app_billing`, `clinic_reads`) are added to an existing database in place, and one setting bounds what a paying app's clinic may keep (`SPINE_BACKBONE_PAYING_CLINIC_MB`, 2 TB). `npm run cli -- clinic-month-paid <app-id>` notes that a month an app's billing ended without was paid.
- Two columns on a clinic (`recovery_set`, `recovery_by`), and one on its members (`key_slot`) are added to an existing database in place, as are the marks a clinic's keys are checked by (`start_mark`, `recovery_mark`) and a table for what ties their versions together (`backbone_key_links`).
- **Before you upgrade, if clinics keep records here:** the people of a clinic have their own sign-in inside its app now, and no longer a Spine account. Each one's place is moved over by their email at the first start, and nobody is in until they begin again in the app: the owner proves the printed recovery key, then lets the others back in. **An owner who no longer has the paper cannot get back in, and the clinic's records stay closed**, so ask each owner to find it first. The move does not go back: take a backup.

### For people who build clinic apps

- **To change in an app that keeps a clinic's records on Spine:** the clinic's people, the owner too, sign in on the app's own page with a passkey or a password and have no Spine account. The `clinic` scope, `/api/backbone/sessions` and keys kept in a Spine account are gone. spine-client 0.10 has the new sign-in ([docs/clinic-backbone.md](docs/clinic-backbone.md), steps 1 and 8).
- A patient with no Spine account can open their copy of the chart inside the app, with a passkey or a password, and the documents and X-rays of their visits with it, which are shared unless the clinic holds one back ([docs/clinic-backbone.md](docs/clinic-backbone.md), step 10).

- Keeping clinics' records on Spine is paid for where the instance sells it, by each clinic's patients treated in the month and what it keeps, after three free months; signing in and visits stay free. "Clinic apps" shows what each clinic uses and comes to, and is where billing is set up with a maximum. **To handle in your app:** a write to the backbone can now answer 402 `unpaid`, once what is owed has waited thirty days; reading goes on ([docs/integrations.md](docs/integrations.md)).
- **To change in an app that keeps a clinic's records on Spine:** each version of a clinic's or a care file's key now carries a proof that whoever made it held an earlier one, and each member's key pair a mark of the first, so staff devices can refuse a key Spine made up ([docs/clinic-backbone.md](docs/clinic-backbone.md), "Which versions a device believes"). Setting a clinic up, accepting an invitation, a new key pair, a new recovery key and a new version are refused without them (`mark`, `link`, `no_key`), and every sealed key is sent with the public key it was sealed to (`409 changed` when it is not the member's now). The invitation carries a check code from person to person. A clinic's id is now made from what its owner's device sends, and the same set-up sent twice is refused (`exists`). `missing` names whoever lacks any version, and the clinic's own view has one too. A clinic made before has none of this and is set up again. `@omn-edge/spine-client` does the app’s side since 0.9.0.

### For people who use Spine

- Reading the text of a scanned page on the device goes on when its text reader crashes (seen in Safari's engine): the page is read again with a fresh one, and later pages are not read with the one that crashed.
- Withdrawing from a purchase in its fourteen days is one button on your account page, for a plan and now for extra pages too: it shows your name, the purchase and where the confirmation goes before you confirm, and the confirmation says all of it with the day and the time. For extra pages you get back what you paid for those you have not used.
- "Choose" on the plans page opens the page where you pay over the one you are on, so your records stay open. It asks for the invoice's details, a discount code and your card in one place. Cancelling a plan, and keeping it after all, is one press in your account.
- 100 more pages can be bought from the account page on every paid plan at any time, not only when the month's pages are nearly used, and paid with the card your plan is paid with.
- The payment page no longer stands on white where your device is set to dark.
- People who work at a clinic sign in inside the clinic's app, with a passkey or a password, and need no Spine account. A patient without one can open there what the clinic shares with them.
- A clinic's owner can hand the clinic to one of its admins, and replace its printed recovery key: the clinic's key is sealed to the new paper at once, and each patient's file as someone who holds its key opens it (or all at once with the old paper). Both people are mailed.
- The app is told when a new approval replaces the inbox it was sending a patient's visits to.
- A link is made in seconds, not minutes: the pages your vault already holds are not downloaded, converted and uploaded again for each link. The link carries the key of each page it shows, and the server serves those pages to its reader. A photographed page gets a smaller copy made for links the first time one needs it, kept for every link after. A link made on a phone that went to sleep on the way used to fail.
- A link that fails because the connection was lost (a phone that slept, say) now says to check the connection and try again, instead of asking to write to support.
- While a link is being made, the page says so, with a spinner, and to keep the page open.
- A page read from a PDF stays a JPEG when you turn it, instead of becoming a PNG many times larger.

### Security and privacy

- The server now learns which of your sealed vault files each link serves, as random ids, and that two links show the same page; it still cannot open them. Whoever opens a link has the keys of all its pages, each of which opens that one file only, and keeps them after the link ends; the files themselves are given only through a live link that lists them. A page is checked against what you saved before it is shown (SECURITY.md S-160).

## 1.2.1

### For whoever runs an instance

- The server keeps a checksum (SHA-256) of each sealed vault object when it is stored, checks it before serving an object from the machine's own disk, and the backup checks it before copying one. A disk can change a stored byte, or read one wrongly, without an error: such an object is answered as damaged rather than sent, and a write is read back once stored (which catches a write that went wrong on its way to the disk), and written again, or refused for the device to send again, when it differs. Each backup run checks every object and its copy: a changed copy is copied again, and a damaged object is put back from a copy that is still what was stored, its damaged bytes kept a week in `vault-damaged/`; one it cannot put back is named and the run ends as failed. `npm run cli -- check-vault` checks every object and says what the backup holds of each damaged one; `--restore` puts back those whose backup copy is good, and `--record` gives a checksum to objects stored before, where their backup copy agrees. The column is added to an existing database in place; objects stored before have none until `--record` or their next write.

### For people who use Spine

- The printed emergency card is one language on each side. Its front mixed two: the headings Allergies, Medicines and Conditions came from the language the card was written in (English, for a card that had never kept one) and its other words from the screens' (Romanian, say). Every word of the front is now the card's language, chosen on the card's page ("Language of the card", one of the four the screens are written in, starting from your account's) and kept with the card; a card saved before has your account's until you save it, and a second language can no longer be the same as the first. The line that counts what did not fit says "3 more lines: scan the code" instead of "+3 more".
- A link is made even when a page's picture cannot be read on this device (its file is damaged, or does not open): the page goes without its picture, and Spine says which document and pages, to upload again. One damaged file used to stop every link, with a message that blamed the connection.
- When a link for a clinic's app is not made for a reason other than the connection, the page says what failed instead of asking to check the connection.
- A consultation whose specialty is on no list of Spine's (a homeopath's, say) is no longer filed under the nearest name, such as General medicine: it keeps the specialty as printed.

### Security and privacy

- Reviewed before release: each change was read by a code review, and the vault's storage and the backup (SECURITY.md S-159) by a security review too, which found that a part read made the server read a whole object and that an object being written over could be taken for damaged (both fixed here with a test each); a second code review of the backup's repair found it could put older bytes over a newer write (fixed). The new screens were rendered at desktop and phone width in four languages, light and dark, and three of their sentences corrected.

## 1.2.0

### For whoever runs an instance

- A clinic app outlives the account that registered it. Deleting that account used to delete the app, and with it every clinic run through it became unreachable; now the app stays, keeps working for its clinics and patients, and waits until the support job gives it to another account: Support › Clinic apps, "Give it to an account", or `npm run cli -- give-app <client_id> <email>`. The database is changed by itself at the first start (`clinic_apps.user_id` may be empty; on SQLite the table is made again with its rows).
- An app that never served anyone (nobody allowed it or used it, the developer included, and no clinic or inbox was made for it: one waiting for review or declined, usually) is deleted with its developer's account. When the support job gives an app to an account, the app's contact address is told by mail that it has a new developer.
- `SPINE_INBOX_STUDY_MB` is now the one limit on the size of a single large scan a clinic's app sends: the patient's device no longer stops at 2 GiB of its own. The totals (`SPINE_INBOX_STUDY_ACCOUNT_MB`, `SPINE_INBOX_STUDY_APP_MB`) and the patient's storage still apply.
- **Everyone is asked to agree again** at their next sign-in: the privacy notice says what deleting the account of a clinic app's developer keeps and deletes (`HEALTH_CONSENT_VERSION` is 2026-12-21).

### For people who use Spine

- When a doctor ends a connection, the patient's Spine ends the links the patient shared with that doctor the next time it opens, as it already did when the patient ended it; before, they stayed open until they expired, only hidden from the doctor. A link that could not be ended is said on the patient's panel, with a way to try again.
- When a practice is declined as a fraud, or a doctor deletes their account, Spine ends the links patients shared with that doctor itself, at once; before, they stayed open until they expired. Once no link is left, the patient's panel says the connection has ended and nothing they shared opens for the doctor any more.

### For doctors

- A conversation's header has "End the connection". It says first what ending does: the patient can no longer write or connect again, Open records no longer opens what they shared, and what was written stays. The links themselves stop opening the next time the patient's Spine opens, and the confirmation says so.
- When a patient shares more than one thing at once (today's visit and documents chosen for a month, say), "Open records" lists each, with what it holds and until when, and the doctor chooses which to open; before, only the one that ends last opened.
- Reading a link of a patient already connected with you no longer offers "Ask to connect".
- "Open records" under a patient's shared message is an outlined button, as it is everywhere else, and is offered only while the connection is open and something is shared.

### For clinic apps and their developers

These change what an app sends; [@omn-edge/spine-client](https://github.com/OMN-Edge/spine-client) 0.7.0 does each, and Spine's own tests run against it. An app that calls the routes itself follows [docs/integrations.md](docs/integrations.md#5-a-link-for-an-appointment-when-it-is-booked) and [docs/clinic-backbone.md](docs/clinic-backbone.md#9-deposits-from-patients).

- **A new drop-box version needs the app's certificate of its key.** `POST /api/backbone/clinics/:id/dropbox` takes `certificate`: the app's server signs `spine-dropbox-key:v1`, the app, the clinic, the version and the key with the app's registered signing key (`spineApp().dropboxCertificate`), for an owner or admin of that clinic. Without one that checks, `400 certificate`. Spine gives the certificate with the key, and a patient's device seals an appointment link's address only to a key whose certificate checks with the app's key it pinned; the app's page checks it before it seals a deposit (`depositPlace`, `sealDepositHeader`).
- **Drop boxes with no certificate that checks take no appointment links** until the clinic makes a new version: every drop box set up before this release, and every one whose certificate was signed before the app replaced its keys. `GET /api/backbone/clinics/:id/dropbox` shows `needs_certificate: true`, the patient's side gets `certificate: null`, and the person is sent back with `#error=clinic_unavailable`. Have the page of the clinic's owner or an admin make the next version, once after the update and again after new keys.
- **Following a deposit needs its secret.** A deposit's start answers a `secret` once; reading, finishing or cancelling the deposit needs it in `X-Deposit-Secret` (`404` without it, or with another). Deposits started before this release keep the old rule until they go.
- An app keeps working when its developer's account is deleted, and waits for the support job to give it to another account, which can then change it, keys and secret included ([docs/integrations.md](docs/integrations.md), "When its developer's account is deleted"); one that never served anyone is deleted with the account.
- A study is limited only by the instance's `SPINE_INBOX_STUDY_MB` (and the inbox totals and the patient's storage): the patient's device no longer refuses one past 2 GiB.

### Security and privacy

- `GET /api/practice/asks/:share`, which tells a doctor reading a link whether its patient is connected with them, answers at most sixty times a minute from one address.
- Reviewed before release: each change was read by a code review; the drop box's certificate and the deposit's secret by a security review too, which found a way round the pin through a clinic's inbox (closed: an app's inbox is never pinned on first use, and the browser remembers its pin), and a final review of the whole found three places where the pieces met (links to a practice declined as a fraud kept open, a drop box left trusted after an app's new keys, this changelog missing what apps must change), fixed here with a test each. A browser check now drives the doctor's side end to end (`check:doctors`).

## 1.1.0

### For whoever runs an instance

- **Nothing to do to upgrade.** No setting is renamed or removed, and every new one below has a default; leave them out and Spine runs as before.
- The database needs nothing from you: new tables and columns are added to an existing one at the first start. The few columns and the table removed in place belong to the clinic parts new in this release, so a 1.0.0 database has none of them.
- **Everyone is asked to agree again** at their next sign-in: the privacy notice and the terms changed (`HEALTH_CONSENT_VERSION` is 2026-12-19, `TERMS_VERSION` 2026-12-16).
- Doctors can open a practice on Spine ([docs/doctors.md](docs/doctors.md)). Every practice waits under Support › Practices for a person with the support job, who sees its college certificate, its register entry and flags for the same number or certificate on another account, and opens it, declines it or declines it as a fraud.
- `SPINE_REGISTER_LOOKUP=off` stops the one lookup of a dentist's number in the college's public register; unset (the default), it is looked up once and the reviewer sees what the register said.
- Clinic apps are registered by their builders and opened by the support job, on the admin page or with `npm run cli -- open-app <client_id>` ([docs/integrations.md](docs/integrations.md)). The admin page's list of what waits, and the morning mail to whoever holds the support job, now say when a practice or a clinic app waits for review.
- `SPINE_OIDC_SECRET` (optional; when set, held at start to the same rules as `SESSION_SECRET`) is what "Sign in with Spine" signs its tokens with and makes each person's identifier for each app from. Unset, it is derived from `SESSION_SECRET`, so changing that secret would change both for every app: set it before apps are in use if you may ever change `SESSION_SECRET`. The relay is not given it: `systemd/spine-relay.service` and `compose.yaml` take it out, so if you set it, install the new unit (`sudo ./install.sh -s`); a relay that still holds it says so in its log at start.
- A clinic's own records on Spine are bounded by settings, each with a default ([docs/configuration.md](docs/configuration.md), [docs/clinic-backbone.md](docs/clinic-backbone.md)): `SPINE_BACKBONE_CLINIC_MB` (50 GB a clinic), `SPINE_BACKBONE_STATE_KB` (2 MB for a file's current state), `SPINE_BACKBONE_READ_MB_PER_HOUR` (20 GB read an hour by one session) and the `SPINE_BACKBONE_DEPOSIT_*` settings for the files patients leave in a clinic's drop box. A value out of range stops the start, and so does a `SPINE_BACKBONE_CLINIC_MB` not larger than twice `SPINE_BACKBONE_DEPOSIT_CLINIC_MB`.
- What a clinic's app may send to patients is bounded too, each with a default: `SPINE_INBOX_HISTORY_*` (the first day of an inbox, when a whole history may be sent), `SPINE_INBOX_WAITING_TOTAL_MB` and `SPINE_INBOX_APP_WAITING_MB` (what waits in all inboxes, and in one app's), and `SPINE_INBOX_STUDY_*` (large scans sent in a visit). Visits wait in the database and scans in the object store, so raising them is a decision about their size.
- With `SPINE_LIMITS=store`, a clinic app's calls to an inbox, a clinic's sessions, an upload's pieces and the hourly bytes read of a clinic's records are counted in the database too, for every instance together.
- A file larger than 16 MiB is saved to the vault in pieces of 16 MiB, so it fits under Cloud Run's 32 MiB request limit. The Cloud Run files now set `SPINE_VAULT_MAX_OBJECT_MB` and `SPINE_SHARE_MAX_MB` to 30; a copy of your own should too ([docs/deploy-cloud-run.md](docs/deploy-cloud-run.md)).
- `SPINE_MAILER=outbox` writes each mail to a file (`SPINE_MAIL_OUTBOX`, default `outbox.jsonl` in the data directory) instead of sending it, and `npm run cli -- sandbox-people` makes invented people to try a clinic app with. Both are for a test copy and refused on a real address.
- Under `SPINE_REGISTRATION=approval`, `npm run cli -- allow-signup <email> [--days=14]` lets an address in before it asks (up to 90 days): its account is approved when the confirmation link is used. It needs a mailer; `allowed-signups` lists them and `allow-signup-remove` takes one off.
- `sudo ./install.sh -u` makes a test machine follow a branch (`SPINE_UPDATE_BRANCH`, default `develop`): every five minutes it builds the newest commit whose CI passed, backs up, switches, and goes back if the server does not answer ([docs/releasing.md](docs/releasing.md), "Following a branch").
- An instance that sells shows ANPC's SAL pictogram, linked to its complaints page, in the public footer; one that sells nothing shows none. [docs/operator-checklist.md](docs/operator-checklist.md) lists what the new terms promise that only you can do: answer reports of illegal content, answer complaints, and give notice before ending an account.
- A build downloads the chat (`@omn-edge/chat-kit` 0.1.1) and the scan viewer (`@omn-edge/scan-kit` 0.3.0) from their own GitHub releases, each held by its hash in the lockfile, so `npm ci` needs to reach github.com.

### For people who use Spine

**Adding and keeping documents**

- An export imported again comes back as it was: uploads keep their order and dates, an upload whose grouping was waiting is waiting again, and translations are carried so nothing is translated twice.
- An export imported into an archive that already has records adds to it and changes nothing there: a document you already have stands for the exported one, episodes are never merged (one that meets yours comes back as a suggestion), and an export of another person asks before it adds anything.
- A file of an export that could not be restored can be restored again from its row, without the AI and without the zip. An export names the version of Spine that made it.
- The Upload page keeps what became of each zip until you tick it as seen: only the counts that are not zero, and a file that could not be restored said above the list.
- File names made on a Mac are read right from a zip.
- Exporting, signing out and leaving the demo cover the screen while they run.
- Files larger than 16 MB are saved in pieces, so a large file can be saved where the service limits the size of one request.
- The timeline's note that an upload waits for its grouping leads to that upload.

**Doctors and clinics**

- You can connect with a doctor's practice by scanning the code on their sign, from their profile page, or by saying yes to a doctor who read a link you sent. You choose what the doctor sees: nothing for now, today's visit for two hours, or documents you pick for a time you pick.
- A conversation with a doctor is sealed between your two accounts, and your doctors come first in the chat panel. A doctor's ask to see something is matched against your documents on your device, and you tick what to share.
- A link given to a doctor lets the doctor ask the assistant about what it shares, a tick you can take off.
- "Sign in with Spine" lets you sign in to a clinic's app with your Spine account. You choose what the app may have, and each app sees you under a different identifier. Coming back to an app you allowed no longer shows the whole window each time; an app that changed its name, addresses or keys is shown to you again.
- Under Account, each clinic app you allowed has "What it did": when you allowed it, when it signed you in, when it sent you something, and when you stopped it. Never what was sent.
- A clinic's app can send your visits: they arrive as uploads, marked with who sent them. A clinic's own record of the visit is used instead of reading the file with the AI, and a corrected visit replaces the earlier one, which stays as history.
- A link for an appointment, given from a clinic's app, opens only from a set time and ends when you were told. It is sealed to the clinic you chose, so the app's server cannot read its address.
- A large scan a clinic sends (up to 2 GB) waits for you to take it in or decline it. "Look at the scan" opens it on the Upload page, compressed forms too; it shows and does nothing else, and is not a tool for diagnosis.
- "Allow it to send my history now", under an app on Account, lets a clinic send your whole history for a day, once a day.
- You can send files to a clinic's app for its staff to review; under Account you see each one's state (sent, accepted, not accepted, removed), never more.
- If an app's keys change from those you approved, the window says so and Allow needs a second press.
- If you work in a clinic that keeps its records on Spine, you are told by mail and under Account when a new drop-box key or a new clinic is made, and by mail when your role changes.

### For doctors

- A practice opens from the For doctors page, beside your own records and never mixed with them, in three steps: who you are, your college certificate and register entry, and a profile. A person checks it before it opens; a new name on it is checked again.
- A dentist gives their CMSR number, which is looked up once; a physician gives the address their CMR certificate's code opens; a doctor elsewhere names their register.
- On the profile, languages are picked from a list and when you answer is one of four ready sentences or your own words; patients read both in their language.
- Your sign carries a code for patients to scan. "Show the code" fills a phone's screen with it and keeps the screen on, the sign can be printed, and the profile's address copied or shared. On a phone the sign sits above the list of patients.
- Patients and conversations are pages of the practice; "Open records" opens what a patient shares now, in a tab of its own.

### For clinic apps and their developers

- Apps are registered at `/clinic-apps` and reviewed before they open. An app's keys are made in the developer's browser and saved as a key file, and can be replaced. The guide is [docs/integrations.md](docs/integrations.md); every route an app calls is described at `/api/openapi.json`, and the guides are served as an MCP server too.
- "Sign in with Spine": PKCE, an exact return address, an EdDSA ID token, a different subject for each app, silent sign-in (`prompt=none`) and a remembered approval.
- Visits are sealed and signed to the patient's inbox. A file may carry a `record` that is read in place of the file, records may be sent alone, `replaces` corrects an earlier visit, and a cabinet's own key, certified by the app, may sign a visit.
- A study of up to 2 GiB is sent to a patient's inbox in resumable pieces.
- `GET /api/apps/events` tells the app what happened: visits taken, partly taken or refused, studies taken, declined or expired, history windows, grants ended, and members added, changed or removed. Spine never calls an app.
- The clinic backbone keeps a clinic's own records sealed with a key Spine never holds ([docs/clinic-backbone.md](docs/clinic-backbone.md)): members and roles (owner, admin, doctor, front desk), invitations, a recovery key, a new key when someone leaves, care files sealed to their care team, a front desk that asks to read one for 1 to 12 hours, and a log of who opened what.
- A file keeps a current state read and replaced whole, with its history; large records are uploaded in resumable pieces and read with `Range`; writes take an `Idempotency-Key`; every refusal has a code.
- A patient's copy of their care file is sealed to a key the patient's own device makes, under app keys the device pins; patients can send files to a clinic's drop box, reviewed one at a time by its staff.
- A staff member's backbone session is held by their own page, bound to a key it made (DPoP), never by the app's server. The app learns who works at its clinics from the `spine_clinics` claim, the feed and a members route, and a member's role changes in place.
- A record keeps the role its writer held when it was stored, and the log gives the roles each change gives.
- The clinic's log, a file's records and states, and a copy's versions are paged with the `next` each page gives, so no row is skipped; `before` still works. A patient's copy is read with `Range` too.
- The app's usage page shows what it used by month, patients on file and patients treated this month.
- `@omn-edge/spine-client` (0.6.0) is the app's side of all this, and Spine's own tests run against it. A test copy of Spine runs on a developer's machine with invented people and no AI service ([docs/integrations.md](docs/integrations.md#testing-an-app)).

### Fixes

- "Check the values read with low confidence" could open an empty list: it counted the results read with low confidence (a lab value, a vital) but listed only the other values. The results are listed too now, with Keep and Save as the others.
- Signing out in Safari could wait for good and leave the session open on the server; it no longer waits on the browser's local copy.
- A document's own page lists its extracted fields again when nothing is being edited.
- An export asked for while an import was still being restored could miss that file's pages; it now waits for the restore.
- A restored file whose failure could not be written down left its import waiting for good; the import now ends, with the reason in the log.
- Finding related documents no longer waits for good on an AI service that stops answering; it gives up after a minute, as the other AI calls do.

### Security and privacy

- The doctors' side, clinic apps and the clinic backbone were each reviewed for code and security before they were merged; the findings are fixed (S-145 to S-150, and S-144 closed). [SECURITY.md](SECURITY.md) M-60, M-61 and M-62 say what each protects and what it does not.
- Security pass 25 reviewed everything new since 1.0.0 and fixed S-151 to S-158: among them, an app that changes its name, addresses or keys is shown again before a silent sign-in, declining an app closes it whatever its state, and a reviewer cannot decide on their own practice.
- A patient's key for an app's copies is made on their device; an app's server can no longer make it.
- Vite 7.3.8 and semver 7.8.6, past two advisories (neither reached production).
- The privacy notice says what is kept of practices, certificates, an app's sign-ins and events, imports, the key to a patient's copies, what an app is told of a clinic's people and their roles, and an address let in before it asks; the terms add how to report illegal content, complaints and taking your records elsewhere for free.
- Reviewed before release: security pass 26 read everything since pass 25 (the clinic page sessions and their keys, members and roles, patient copies and their keys, app key pins, sign-up allowances, sealed appointment links, record roles, export, import and restore again) on the server and on the device, and found nothing to fix at confidence 8 or more; a code review of everything since 1.0.0 found twenty-one bugs, all fixed with a test each (among them a doctor's practice that a failed load could blank, a link left live when handing it to a doctor failed, and a dropped pin a dishonest server could use to change a doctor's key); the documents were checked against the code (559 claims, 26 corrected).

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
- Billing is a part of its own (docs/billing-service.md (since removed)): Spine reaches it through one client and reacts to what it says, and keeps its own copy of each account's plan (`plan_state`, made and filled from billing at the first start). The services that number invoices are plugins that pass one set of tests; a refund of an invoice numbered by a service the settings no longer name stops on Billing › Invoices with the reason, instead of going to the wrong one.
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
- Spine's own link to ANAF's e-Factura (`SPINE_INVOICING=efactura`, docs/efactura.md (since removed), the `spine-anaf` package): the UBL XML in CIUS-RO, the numbering, the upload, ANAF's answer, ANAF's own validation before the upload, the authorisation by certificate on the operator's page. The other way to invoice is a service, Billyou (`SPINE_INVOICING=billyou`), behind the same interface; the buyer reads Spine's own bilingual PDF either way.
- Invoices for the operator's payments: put on a queue and made at once and then every hour until done, a refund reverses the invoice with a credit note dated the day of the refund, the operator is told when one stops and mends it on the admin page or the CLI, and a buyer may withdraw from a purchase within fourteen days. The privacy notice, the terms and the refund policy (`/refunds`) say what is kept and for how long.
- VAT by buyer: "VAT on invoices" on `/admin/invoices` says whether the company is registered for VAT, from which day and whether it has joined the One Stop Shop. Not registered, an invoice carries no VAT and the art. 310 mention (outside the EU, "neimpozabil"); registered, a person in Romania is charged Romania's rate, a person in another EU country the rate of their country once the OSS is on, a person outside the EU none. An invoice keeps the rate it was made with. An invoice in another currency takes the National Bank's rate of the invoice's own day.
- A monthly (or quarterly) summary of the invoices and credit notes for the accountant on `/admin/invoices`, as a CSV and a PDF to sign, with the VAT by country and rate the One Stop Shop declaration is made from (OMFP 2634/2015, annex 1, docs/efactura.md (since removed)).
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
