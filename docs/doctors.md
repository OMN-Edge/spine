# Doctors on Spine

A doctor can open a **practice** on Spine, beside their own records in the same account. The patients who choose that doctor connect with the practice, write to the doctor, and share what the doctor needs to see, for as long as they choose. This page says how it works and where each part lives. The security entry is SECURITY.md **M-60**; the requirements are FR-DOC-01 to FR-DOC-12 in [requirements.md](requirements.md) (FR-DOC-08 to FR-DOC-12 are a clinic's app).

## What a person sees

- **A doctor** opens a practice from `/practice` (the page for doctors, `/for-doctors`, leads there). Three steps: who they are (title, name, what they practise), their college membership certificate and their entry in their college's register, and a profile (photo, places they see patients if they want to list them, the languages they speak ticked from a list, when they answer chosen from ready sentences or written in their own words, a few words). Then a sign for the desk with a code, which "Show the code" also puts alone on the whole screen of a phone. The practice is one entry in the menu that says whose records are open (`PersonMenu.tsx`): choosing it swaps the bar's pages for Patients, Conversations and Profile, and choosing a person goes back to the records. A doctor's own records and a practice never mix.
- **A patient** connects by scanning the code on the doctor's sign, by opening the doctor's profile at `/dr/<address>`, or by saying yes to a doctor who read a link they sent. Connecting asks what the doctor may see: nothing for now, today's visit (everything, for two hours), or documents they choose (for two hours, a day, a week or thirty days). The doctor then appears in the chat panel under "Your doctors", which comes first, above the clinics and the assistant and support, each with a conversation of its own.
- **A conversation** carries words, a doctor's ask to see something, and the patient's answer to it. An ask is words; the patient's device finds documents whose words match it (a word search on the device, no model) and offers them first; the patient ticks the right ones and chooses how long. The doctor's side has "Open records", which opens what the patient shares now in a tab of its own, as any reader of a link.
- **A clinic's app** is connected from the app itself: the person presses "Sign in with Spine" there, ticks on Spine's consent page what the app may have (their email, their name and date of birth, their allergies, medicines and conditions, sending them visits, asking for a link when they book an appointment, their practice on Spine, working in the clinic's own records as one of its staff, sending files to the clinic for its staff to review), and goes back to the app. A visit's documents arrive as uploads into the records that were open when they allowed it; a link for an appointment opens two hours before it and ends two hours after. A doctor signs in to the app the same way, and the app can then offer a patient a tick to connect with that doctor on Spine. Connected clinics show in the chat panel under "Clinic software"; what a person allowed is listed, and ended, under Account. Apps are registered at `/clinic-apps` and opened by the support job. The protocol, and how such apps should look and read, is [integrations.md](integrations.md); the security entry is SECURITY.md **M-61**.
- **The operator's side** has Practices under Support (`/admin/support/practices`): every practice waits there before it opens, with its certificate, its register entry and what the register said, and the flags for the same number or certificate seen on another account. A person opens it, declines it with a reason the doctor reads, or declines it as a fraud. Below the queue are the frauds kept, each deleted only at the request of the doctor whose name it used.
- **A link given to a doctor** (today's visit, or documents chosen) lets the doctor ask Spine's assistant about what it holds: a tick, on by default, that the patient can take off. It is the link's own "allow questions", so the assistant sees only what the link shares and the questions are counted on the patient's account like any reader's.
- **In the practice's pages** the records' own first steps ("Getting started") are not offered; the assistant's button stays, for help with the screens and to reach support.

## The register step

Spine does not confirm who anyone is, and says so: a profile shows the register number "as stated by the doctor" with a link to the college's register. The step is a filter for what plainly is not a doctor, and **every practice waits for a person** before it opens: the registers are public, so a number and a name that match prove nothing alone.

- **The certificate.** Every doctor gives a photo or a PDF of their college membership certificate, with this year's endorsement, before their register entry (`PUT /api/practice/certificate`, at most 8 MB, a PDF, JPEG, PNG or WebP by its first bytes, never by its name). It is kept with the account in the object store (`server/src/practices/certificates.ts`), **not end-to-end encrypted**, so a person with the support job opens it; it is never shown to patients. A new one replaces the old and sends an open practice back to a person.
- **A dentist** gives their CMSR number (eight digits, "Cod RU"). Spine asks the college's public search once (`server/src/practices/register.ts`, `lookUpCmsr`) and shows the person reviewing what it said, and whether its name is the one the doctor gave. It never opens a practice by itself.
- **A physician** gives the address the QR code on their CMR certificate opens. The physicians' register forbids automated lookups in its terms and sits behind a captcha, so Spine never asks it: the address is kept as given, checked to be on `regmed.cmr.ro`, and a person opens it.
- **Another country**: the register's name, the number and an address to look it up, all looked at by a person.
- **A new name** on a practice that gave its entry sends it back to a person, so a practice cannot open under one name and go on under another: any change of the title or of the name as written (compared as written, NFC, not folded) does, and the register is asked again at most ten times an hour for an account (past that, the person reviewing reads "not asked").

`SPINE_REGISTER_LOOKUP=off` stops the one lookup; the person reviewing then reads "not asked".

## What is kept

Each register entry an account gives is written down (`practice_trail`): the register, the number (folded: spaces, dots, dashes and slashes taken out, and lowercased), the name given and the SHA-256 fingerprint of the certificate file. The review queue flags another account, live or deleted, with the same number in the same register or the same certificate, and says in which state it is (open, waiting, declined, deleted, or a fraud).

- **When a doctor deletes their account**, the certificate file and the practice go; the trail row stays without the account (`user_id` emptied), with no end date, so the same number or certificate is flagged on the next account that tries. The privacy notice says so.
- **"Decline as a fraud"** declines the practice whatever its state, for good (nothing the account sends afterwards, a new entry, certificate or name, puts it back before a person), ends every connection with it (as ended by the practice, so no patient reopens it), drops the links addressed to it, and keeps on its trail rows the account's email, the profile as written and the certificate file, beyond the account's deletion. The queue lists one record for each account declined so; a person with the support job deletes it (all of that account's rows, and the file) only at the request of the doctor whose name was used; each decision and deletion is in the staff log.
- **Limits of the flags**: the fingerprint is of the file's bytes, so a certificate photographed again or saved again is not flagged by it; the number is compared with spaces, dots, dashes and slashes taken out, and a physician's register address stands for the number when none is given. The person reviewing compares the certificate itself.
- **Backups**: on a machine with a disk, the certificates are files under `DATA_DIR/certificates/`, which the nightly backup (it mirrors the vault) does not copy; on a bucket they are in the bucket.

## Who holds what

| | Where | Who can read it |
| --- | --- | --- |
| The profile (name, photo, what they practise, places, languages, hours, the register entry as stated) | `practices` | Anyone with its address: it is written to be read |
| What the dentists' register said of a number, and a person's review | `practices` | The doctor, and the support job |
| The college certificate (a photo or PDF, not end-to-end encrypted) | `practice_certificates` and the object store (`certificates/…`) | The support job; deleted with the account unless kept as a fraud |
| Each register entry: register, number, name, the certificate's fingerprint; for a fraud also the email, the profile and the certificate | `practice_trail` | The support job; outlives the account |
| Who is connected with whom, how they came, when they last wrote | `practice_links` | The two sides, and the operator (it is not sealed) |
| Each side's pin of the other's public key | `practice_links.patient_pin`, `doctor_pin` | Sealed under that side's account key |
| A doctor's ask to connect, with their note | `practice_asks` | The patient; the doctor sees it as waiting whatever the answer |
| A link addressed to a doctor: its key, boxed to the doctor's account key from the patient's | `practice_grants` | Only that doctor opens it, and only from that patient |
| Messages | `practice_messages` | Boxed between the two accounts; the server sees sizes and times |
| A clinic's app: its name, return addresses, public keys, its secret's hash, the review | `clinic_apps` | The support job; its name and keys to anyone the app sends to the consent page |
| What a person allowed an app, and a sign-in's one-time code (by its hash) | `app_grants`, `oauth_codes` | The person; the code for two minutes |
| A clinic app's inbox: the token's hash, whose records, the app it was made for, the app's pinned signing key | `clinic_inboxes` | The patient; the pin is sealed under their account key |
| What a clinic sent, and the patient's device's replies | `clinic_deliveries`, `clinic_replies` | Sealed to the inbox's key, and boxed to the clinic's key; removed once taken |

A message and a link's key are `crypto_box_easy` from one account's private key to the other's public key (`web/src/crypto/practice.ts`), never an anonymous sealed box, so a box the server made with a key of its own does not open as the patient's. Each side pins the other's key the first time and refuses a different one later. A patient who scanned a sign also compares the whole fingerprint of the doctor's key that the code carries after the `#` (`#k=`, `web/src/practice.ts`) with the key the server hands out, before connecting; people read eight characters of it, the device compares all of it. A doctor pins a patient's key the first time it is used, with nothing to compare it to: that is the gap SECURITY.md **M-60** names.

## Where the code is

- Store: `core/src/store/types/practices.ts` (the repository and its records), `core/src/store/practices.ts` (written once for both engines; `sqlite/practices.ts` runs it over SQLite), `core/src/store/practice-schema.ts` (the tables, and what deleting an account removes of both sides).
- Server: `server/src/routes/practices.ts`, `server/src/routes/inboxes.ts` (a clinic's app sending visits), `server/src/routes/apps.ts` and `server/src/apps/tokens.ts` ("Sign in with Spine"), `server/src/practices/register.ts`, `server/src/practices/certificates.ts` (the certificate's type, fingerprint and file), `server/src/practices/mail.ts` (mail that says nothing of who wrote or what about).
- Device: `web/src/crypto/practice.ts`, `web/src/crypto/inbox.ts`, `web/src/practice.ts`, `web/src/pages/Practice.tsx`, `web/src/pages/DoctorProfile.tsx`, `web/src/components/practice/` (the conversation, sharing with a doctor and the assistant's tick, the patient's list in the chat panel, the ask on a shared page), `web/src/components/operator/PracticesPage.tsx`.

## Limits

- A link addressed to a doctor is an ordinary share link (scope, end, revoke, the log of openings), so it lasts at most thirty days.
- A link's key changes when its approval is switched or its key mark is replaced (SECURITY.md **S-88**): the doctor's copy of the old key then opens nothing and the patient shares again.
- Fifty messages a day for each side of a connection, 4,000 characters each; a doctor asks once for each link; a mail goes out when a new turn starts, never with a word of it.
- Not for emergencies, said on the profile, on connecting and at the top of every conversation.
