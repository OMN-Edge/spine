# Doctors on Spine

A doctor can open a **practice** on Spine, beside their own records in the same account. The patients who choose that doctor connect with the practice, write to the doctor, and share what the doctor needs to see, for as long as they choose. This page says how it works and where each part lives. The security entry is SECURITY.md **M-60**; the requirements are FR-DOC-01 to FR-DOC-08 in [requirements.md](requirements.md).

## What a person sees

- **A doctor** opens a practice from `/practice` (the page for doctors, `/for-doctors`, leads there). Three steps: who they are (title, name, what they practise), their entry in their college's register, and a profile (photo, places they see patients if they want to list them, languages, when they answer, a few words). Then a sign for the desk with a code. The practice is one entry in the menu that says whose records are open (`PersonMenu.tsx`): choosing it swaps the bar's pages for Patients, Conversations and Profile, and choosing a person goes back to the records. A doctor's own records and a practice never mix.
- **A patient** connects by scanning the code on the doctor's sign, by opening the doctor's profile at `/dr/<address>`, or by saying yes to a doctor who read a link they sent. Connecting asks what the doctor may see: nothing for now, today's visit (everything, for two hours), or documents they choose (an hour to thirty days, as every link). The doctor then appears in the chat panel under "Your doctors", below the assistant and support, each with a conversation of its own.
- **A conversation** carries words, a doctor's ask to see something, and the patient's answer to it. An ask is words; the patient's device finds documents whose words match it (a word search on the device, no model) and offers them first; the patient ticks the right ones and chooses how long. The doctor's side has "Open records", which opens what the patient shares now in a tab of its own, as any reader of a link.
- **A clinic's software** is connected by the patient at the desk: "Connect a clinic's software" in the chat panel shows a code the software scans. The software then sends each visit's documents (taken in as uploads into the records that were open when the code was shown) and can ask for a link for the visit, which the patient gives or refuses on their phone. The protocol, and how such software should look and read, is [integrations.md](integrations.md).
- **The operator's side** has Practices under Support (`/admin/support/practices`): the practices that did not open by themselves, with the register entry to look at, opened or declined with a reason the doctor reads.

## The register step

Spine does not confirm who anyone is, and says so: a profile shows the register number "as stated by the doctor" with a link to the college's register. The step is a filter for what plainly is not a doctor.

- **A dentist** gives their CMSR number (eight digits, "Cod RU"). Spine asks the college's public search once (`server/src/practices/register.ts`, `lookUpCmsr`): an active entry under the name the doctor gave opens the practice at once; anything else (no entry, another name, not active, no answer) waits for a person.
- **A physician** gives the address the QR code on their CMR certificate opens. The physicians' register forbids automated lookups in its terms and sits behind a captcha, so Spine never asks it: the address is kept as given, checked to be on `regmed.cmr.ro`, and a person opens it.
- **Another country**: the register's name, the number and an address to look it up, all looked at by a person.

`SPINE_REGISTER_LOOKUP=off` stops the one lookup; every practice then waits for a person.

## Who holds what

| | Where | Who can read it |
| --- | --- | --- |
| The profile (name, photo, what they practise, places, languages, hours, the register entry as stated) | `practices` | Anyone with its address: it is written to be read |
| What the dentists' register said of a number, and a person's review | `practices` | The doctor, and the support job |
| Who is connected with whom, how they came, when they last wrote | `practice_links` | The two sides, and the operator (it is not sealed) |
| Each side's pin of the other's public key | `practice_links.patient_pin`, `doctor_pin` | Sealed under that side's account key |
| A doctor's ask to connect, with their note | `practice_asks` | The patient; the doctor sees it as waiting whatever the answer |
| A link addressed to a doctor: its key, boxed to the doctor's account key from the patient's | `practice_grants` | Only that doctor opens it, and only from that patient |
| Messages | `practice_messages` | Boxed between the two accounts; the server sees sizes and times |
| A clinic's software: the token's hash, whose records, the patient's name for it, the clinic's pinned signing key | `clinic_inboxes` | The patient; the pin is sealed under their account key |
| What a clinic sent, and the patient's device's replies | `clinic_deliveries`, `clinic_replies` | Sealed to the inbox's key, and boxed to the clinic's key; removed once taken |

A message and a link's key are `crypto_box_easy` from one account's private key to the other's public key (`web/src/crypto/practice.ts`), never an anonymous sealed box, so a box the server made with a key of its own does not open as the patient's. Each side pins the other's key the first time and refuses a different one later. A patient who scanned a sign also compares the eight characters of the doctor's key that the code carries after the `#` with the key the server hands out, before connecting. A doctor pins a patient's key the first time it is used, with nothing to compare it to: that is the gap SECURITY.md **M-60** names.

## Where the code is

- Store: `core/src/store/types/practices.ts` (the repository and its records), `core/src/store/practices.ts` (written once for both engines; `sqlite/practices.ts` runs it over SQLite), `core/src/store/practice-schema.ts` (the tables, and what deleting an account removes of both sides).
- Server: `server/src/routes/practices.ts`, `server/src/routes/inboxes.ts` (a clinic's software), `server/src/practices/register.ts`, `server/src/practices/mail.ts` (mail that says nothing of who wrote or what about).
- Device: `web/src/crypto/practice.ts`, `web/src/crypto/inbox.ts`, `web/src/practice.ts`, `web/src/pages/Practice.tsx`, `web/src/pages/DoctorProfile.tsx`, `web/src/components/practice/` (the conversation, sharing with a doctor, the patient's list in the chat panel, the ask on a shared page), `web/src/components/operator/PracticesPage.tsx`.

## Limits

- A link addressed to a doctor is an ordinary share link (scope, end, revoke, the log of openings), so it lasts at most thirty days.
- A link's key changes when its approval is switched or its key mark is replaced (SECURITY.md **S-88**): the doctor's copy of the old key then opens nothing and the patient shares again.
- Fifty messages a day for each side of a connection, 4,000 characters each; a doctor asks once for each link; a mail goes out when a new turn starts, never with a word of it.
- Not for emergencies, said on the profile, on connecting and at the top of every conversation.
