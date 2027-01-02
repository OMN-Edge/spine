# Spine: requirements

What Spine must do and the technical rules it is built to. The IDs (`FR-…`, `TR-…`, `CR-…`) are the ones other documents cite: [ARCHITECTURE.md](../ARCHITECTURE.md) for how it is built, [SECURITY.md](../SECURITY.md) for the controls and known gaps, [crypto-design.md](crypto-design.md) and [key-hierarchy.md](key-hierarchy.md) for the keys, [relay.md](relay.md) for the model relay, [scenarios.md](scenarios.md) for the flows, [user-stories.md](user-stories.md) for who they are for. Priority says how much a requirement matters (Must, Should, Could). Release says when it ships: Launch is the first public release, built around one loop (upload, organize, share with a doctor in their language), Soon follows it, Later waits for use.

## Purpose and scope

Spine is a personal medical history vault. People upload their records, Spine organizes them into a timeline, and they share them with any doctor, in any country and language, without the operator being able to read them.

In scope: individual use, manual and assisted upload, AI-assisted organization and extraction, time-limited sharing with doctors, live translation. Out of scope for the first release: integration with clinic or national EHR systems, clinical interpretation of results, any feature with a medical purpose under MDR.

Product principles:

- **The operator cannot read patient data.** Servers store the records as ciphertext only (what they can read is listed in the [privacy notice](legal/privacy.md#what-we-process-and-why)); keys never leave user devices unwrapped.
- **Every AI call is visible and opt-in.** The user knows which content goes to which provider, and why.
- **Organize, never interpret.** Spine retrieves, summarizes and translates what the documents say. It never says whether a result is good or bad or suggests diagnoses; the only mark it makes is high or low, by comparing a value with the range printed beside it on the document.
- **The original is always one tap away.** Extracted fields and translations are aids; the source page stays the record of truth.
- **Data is portable.** Full export in open formats at any time, and the stack is self-hostable.

## Privacy model

Spine is zero-knowledge toward its own servers: they store the records as ciphertext only, and decryption happens on the owner's or the doctor's device. "Zero trust" is a different term (a network security model); use "zero-knowledge" and "end-to-end encrypted" in product claims.

Calling an EU model endpoint from the client keeps Spine zero-knowledge, but the model provider does see the plaintext of each call. The honest claim is: *Spine can never read your records; AI features send the content you choose, through a relay that does not store or log content, to an EU-hosted model that keeps nothing.* Say "does not store or log", never "cannot see".

| Party | Sees plaintext | What it can see |
| --- | --- | --- |
| Owner's device | Yes | Everything in the vault |
| Doctor's browser | Yes, scoped | Only the shared documents, until the link expires or is revoked |
| Model endpoint | Yes, transient | The content of each AI call; retention set by contract |
| Spine servers | No | Account details and metadata, never what a document says: the [privacy notice](legal/privacy.md#what-we-process-and-why) lists them all, and [key-hierarchy.md](key-hierarchy.md#who-sees-plaintext) sums them up |
| Email provider | No | That an account event happened, and the mail about the plan, payments and using Spine (the privacy notice names them); never medical content |

One constraint shapes the AI path: the client cannot hold Spine's model API key, so calls pass through a relay that holds it. A plain relay terminates TLS and sees plaintext, so the claim above is about what it stores and logs. A relay in an attested confidential-computing enclave, which the client verifies before sending anything, is the later step that would let the claim be stronger.

## Functional requirements

### Ingestion

| ID | Requirement | Priority | Release |
| --- | --- | --- | --- |
| FR-ING-01 | Upload PDFs, images (JPG, PNG, HEIC), text documents and ZIP archives, including multi-page scans | Must | Launch |
| FR-ING-02 | Detect when a multi-page upload contains several documents and propose a split; the user confirms | Must | Launch |
| FR-ING-03 | Drag and drop pages to reorder, split, merge, rotate or delete | Must | Launch |
| FR-ING-04 | Paste or drop files into the chat to upload; the chat reports back when processing finishes | Must | Launch |
| FR-ING-05 | Run page operations by chat ("do pages 3 to 5 belong together?", "move page 7 into the 2004 referral") | Must | Launch |
| FR-ING-06 | Camera scanning: live edge detection, automatic corner finding with manual adjustment, perspective correction and crop | Must | Launch |
| FR-ING-07 | Flag duplicate uploads using a content hash | Should | Soon |
| FR-ING-08 | Multi-page scan session: capture pages one after another with the phone's camera, set the corners after each, then review and reorder before saving | Must | Launch |
| FR-ING-09 | Scan enhancement for faded and handwritten pages: deskew, shadow removal, contrast boost; the unprocessed photo is kept as the original | Should | Launch |
| FR-ING-10 | All scan processing runs on the device; raw photos never leave it unencrypted | Must | Launch |

### Extraction and review

| ID | Requirement | Priority | Release |
| --- | --- | --- | --- |
| FR-EXT-01 | Extract date, document type, facility, doctor, specialty, stated diagnoses, medications and lab values | Must | Launch |
| FR-EXT-02 | Link every extracted field to the page and region it came from | Must | Launch |
| FR-EXT-03 | Review queue: extractions stay marked as unreviewed until the user confirms or edits them | Must | Launch |
| FR-EXT-04 | Flag low-confidence fields, especially from handwriting, for manual check | Must | Launch |

### Organization and timeline

| ID | Requirement | Priority | Release |
| --- | --- | --- | --- |
| FR-ORG-01 | Group documents into medical episodes; the app proposes, the user confirms | Must | Launch |
| FR-ORG-02 | Build a doctors directory from extractions, deduplicated and editable | Must | Later |
| FR-ORG-03 | Tags, facilities and specialties as filters | Must | Launch |
| FR-ORG-04 | Full-text search across documents and extracted fields, indexed on the device | Must | Launch |
| FR-ORG-05 | Connected documents: the app suggests links; a link counts only once the user confirms it | Must | Soon |
| FR-ORG-06 | Similar documents through hybrid search (full text, semantic, tags, entities), shown as suggestions | Must | Soon |
| FR-ORG-07 | Every suggested link and similar document shows its match reason, built from structured signals: shared terms, doctor, facility, dates, tags, similarity score | Must | Soon |
| FR-ORG-08 | Match reasons and episode titles never state a clinical inference ("follow-up of", "caused by", "may indicate"); the model does not write free-text explanations of links | Must | Launch |
| FR-TL-01 | Spine timeline: one vertebra per entry, a disc between entries, zoom by year or episode | Must | Launch |
| FR-TL-02 | Tapping a vertebra opens the document with its extraction and the original side by side | Must | Launch |

### Chat

| ID | Requirement | Priority | Release | Status |
| --- | --- | --- | --- | --- |
| FR-CHAT-01 | Answer questions only from the user's own documents, citing the source page for every claim | Must | Soon | Partly built: an answer cites the document and the part of it it came from (summary, results, fields …), not the page; citations are checked against what the model was shown (**M-18**) |
| FR-CHAT-02 | Decline clinical interpretation ("is this result bad?") and point the user to a doctor; applies to the ingestion chat too | Must | Launch | Built: the prompt, the panel's note, and `chat-qa.it.ts` (**M-18**) |
| FR-CHAT-03 | Find related documents and episodes on request | Should | Soon | Partly built: related documents (`get_connected_documents`, search by type, dates, tag or provider); no tool reads episodes |

### Follow-up reminders

| ID | Requirement | Priority | Release | Status |
| --- | --- | --- | --- | --- |
| FR-REM-01 | Detect follow-up instructions written explicitly in a document ("control peste 3 luni") and propose a reminder; nothing is inferred from guidelines or results | Should | Launch | Built (**M-53**) |
| FR-REM-02 | The user confirms date and wording before the reminder exists; it links to the source document | Should | Launch | Built (**M-53**) |
| FR-REM-03 | Wording reports the document, not advice: the words are the document's, restated, and the owner's to edit | Should | Launch | Built (**M-53**) |
| FR-REM-04 | Delivered by a mail on the day to the owner and to whoever looks after the person, saying that a reminder is due and nothing of what it is about, on every plan; local notifications on the device are not built | Should | Launch | Built (**M-53**) |

### Sharing with doctors

| ID | Requirement | Priority | Release |
| --- | --- | --- | --- |
| FR-SHR-01 | Create a link scoped to selected documents, selected episodes or the whole history | Must | Launch |
| FR-SHR-02 | Every link expires; default 7 days, options from 1 hour to 30 days | Must | Launch |
| FR-SHR-03 | Approval mode: the doctor requests access, the owner gets an email and approves in the app | Must | Later |
| FR-SHR-04 | Revoke any link instantly; the access log shows when, from which country and which documents were opened | Must | Launch |
| FR-SHR-05 | Doctors need no account | Must | Launch |
| FR-SHR-06 | The owner chooses per link whether the doctor can download or print | Should | Soon |
| FR-SHR-07 | The shared view carries a discreet "Shared securely via Spine" footer linking to the landing page | Must | Launch |

### Doctors on Spine

Added after the launch, on the owner's word of 2026-12-09 (docs/doctors.md, SECURITY.md **M-60**).

| ID | Requirement | Priority | Release | Status |
| --- | --- | --- | --- | --- |
| FR-DOC-01 | A doctor opens a practice beside their own records, in the same account, free; the menu that says whose records are open switches between them | Must | Soon | Built |
| FR-DOC-02 | Opening a practice needs the college membership certificate and an entry in a college's register; every practice waits for a person with the support job, who sees the certificate, what the dentists' public register said of the number, and flags for the same number or certificate on another account, and opens, declines with a reason, or declines as a fraud (kept until the doctor whose name it used asks for it to be deleted); Spine never says it verified anyone | Must | Soon | Built |
| FR-DOC-03 | A practice has a public profile (name, photo, what they practise, places if they list them, languages, when they answer, the register entry as stated) and a sign for the desk with a code | Must | Soon | Built |
| FR-DOC-04 | A patient always makes the first move: they connect by the code or the profile's address, or say yes to a doctor who read a link they sent; a doctor cannot look a patient up and is never told a no | Must | Soon | Built |
| FR-DOC-05 | Connecting asks what the doctor may see: nothing, today's visit (everything, for two hours), or the documents the patient picks, for up to thirty days; a link given to a doctor lets the doctor ask Spine's assistant about it unless the patient takes the tick off; the patient ends it or disconnects at any time | Must | Soon | Built |
| FR-DOC-06 | Patient and doctor write to each other in conversations sealed between their two accounts, listed under the assistant in the chat panel; the assistant is not in them and they say they are not for emergencies | Must | Soon | Built |
| FR-DOC-07 | A doctor can ask to see something in words; the patient's device offers the documents whose words match, and the patient chooses | Should | Soon | Built |
| FR-DOC-08 | A clinic's own app can send each visit's documents to a patient's Spine once the patient allows it, and ask for a link for the visit (docs/integrations.md) | Should | Soon | Built |
| FR-DOC-09 | "Sign in with Spine": a clinic's app registered with Spine and opened by a person signs patients and doctors in, with what each person ticks (email, name and date of birth, health summary, visits, appointment links, a doctor's practice), sealed to the app where only the device can read it; the person ends it under Account; a patient the app signs in its own way can send the clinic files for its staff to review with no tick and no Spine account (the app's server opens that session), and read there what the clinic shares of their file, with the documents and X-rays of their visits, opened with a passkey or a password (docs/clinic-backbone.md, step 10); the clinic's own people sign in inside the app, with a passkey or a password and no Spine account | Should | Soon | Built |
| FR-DOC-11 | The clinic backbone: a clinic's app keeps the clinic's own records on Spine, sealed on the staff's devices with a key Spine never holds, with members and roles, invitations, a recovery key, a new key after someone leaves, and a log of who opened what (docs/clinic-backbone.md) | Should | Later | Built |
| FR-DOC-12 | Whoever builds a clinic's app reads every route it calls described for machines (OpenAPI), the guides on Spine's site, and the same through a documentation MCP server; what each app uses is counted month by month, shown to its builder and the support job (docs/integrations.md) | Should | Soon | Built |
| FR-DOC-10 | A link for an appointment, made when the patient books it in a clinic's app, opens two hours before the appointment and ends two hours after | Should | Soon | Built |

### Translation

| ID | Requirement | Priority | Release |
| --- | --- | --- | --- |
| FR-TR-01 | The viewer picks a language; documents and extracted content translate section by section | Must | Launch |
| FR-TR-02 | Original text shown next to the translation, labelled as machine translation | Must | Launch |
| FR-TR-03 | Allergies, medications and doses highlighted for checking against the original | Must | Launch |
| FR-TR-04 | Translations cached, encrypted, per share, to avoid repeat model calls | Should | Soon |

### Account and export

| ID | Requirement | Priority | Release | Status |
| --- | --- | --- | --- | --- |
| FR-PRF-01 | Several profiles per account (children, elderly parents), each with its own keys | Must | Launch |
| FR-ACC-01 | Sign-up with email and master password; recovery kit generated at sign-up | Must | Launch |
| FR-ACC-02 | The same vault on several devices; passkeys and 2FA supported | Must | Launch |
| FR-ACC-03 | Sample records, explorable before uploading anything real | Must | Launch |
| FR-EXP-01 | Full export: originals plus extracted data as JSON; the export can be imported again | Must | Launch |
| FR-EXP-02 | Account deletion destroys keys, making stored ciphertext unrecoverable | Must | Launch |
| FR-BIL-01 | Plans where the operator offers them: a three-month trial with everything and visible totals (100 pages of AI reading, 50 questions, 30 translated pages), a free plan, and Essential, Premium and Family by subscription, every price being what the billing service says; nothing is deleted when a plan ends | Must | Launch |
| FR-BIL-02 | Price, renewal and cancellation shown before a purchase, cancellation from the account, the card never seen by Spine, and an account with a running subscription not deleted until it is cancelled | Must | Launch |
| FR-BIL-03 | The first 500 paying accounts keep the yearly founding price for as long as the subscription runs | Should | Launch |
| FR-BIL-04 | A self-hosted or private instance has no plans and no limits but its own | Must | Launch |
| FR-BIL-05 | An Essential plan and a family plan for up to six people, each sold only where the operator has named its prices; Essential, Premium and the family plan are told apart by the prices of the subscription | Should | Launch |
| FR-BIL-07 | The plan limits adding, not using: the pages read (counted exactly, apart from everything else the AI does), the archive import (a yearly plan's, once), storage and live share links are limited by plan; questions about the records and translation are counted and not limited on a plan, behind a ceiling no use of an archive reaches, and on the trial are visible totals (50 and 30); on a plan with seats the pool is the plan's and each account is held to Premium's pages; the account page shows the counts and warns from 80% of an allowance | Must | Launch | Built (**M-45**, **M-52**) |
| FR-BIL-08 | The free plan limits how many share links are live, how many times they are opened and how many bytes they send in a month; a paid plan does not (it counts them, behind a ceiling no use reaches); past a limit the links refuse their readers until the next month, the owner's own reads are counted and never refused, and an emergency card is never stopped; a chat question counts once, however many calls it takes | Should | Launch | Built (**M-45**) |
| FR-BIL-09 | The free plan keeps up to fifty pages; the app holds to the limit before it keeps a file and before any page of it is read, nothing is deleted, and a plan with no limit is never told one | Should | Launch | Built (**M-45**) |
| FR-BIL-10 | A paid plan has a one-off allowance of pages for reading an archive, once for the life of the account, used as extra pages once the month's are used, and a pool with a cap for each account on a shared plan | Could | Launch | Built (**M-45**) |
| FR-BIL-06 | A plan with seats can be shared by up to six accounts, the one that pays and five invited by a link that works once; each has the plan's features, the six people of the plan are counted over them all, and they share its AI reading; a seat gives the one who pays no access to what a member keeps, either can end it, and nothing is deleted when it ends | Should | Launch | Built (**M-52**) |
| FR-BIL-11 | Whoever built a clinic's app pays for all its clinics, monthly, by each clinic's patients treated and what it keeps, up to a maximum they set; a clinic that is not paid for keeps reading and exporting (docs/billing.md, "Clinics") | Should | Soon | Built (**M-45**, **M-62**) |
| FR-GRW-01 | The loops in the marketing plan can be counted without identifying anyone: sign-ups from a shared page or a doctor's page, shared pages opened, checkouts started; a waitlist holds an address and a day | Should | Launch |

### Reintroduced after the first scope was cut

The cuts of 2026-10-23 were undone in this order, each with its documents (the marketing plan needs them): the emergency card, several profiles per account, delegating a profile, child profiles and guardians, promotion at 18 (all built), and the Family plan (built, sold where its prices are named). SECURITY.md describes each (**M-47** to **M-52**). Installable mobile apps stay out.

| ID | Requirement | Priority | Release | Status |
| --- | --- | --- | --- | --- |
| FR-FAM-01 | A child's profile is kept by a guardian under their account, with the child's birth date sealed in its record; other guardians can be let in | Must | Launch | Built (**M-50**) |
| FR-FAM-02 | A child has an account of their own only from sixteen, when their guardian invites them; below sixteen the page does not offer it | Must | Launch | Built (**M-50**) |
| FR-FAM-03 | At eighteen the person can take the profile into their own account in one step, under a new key; the access of the guardian who kept them is paused, not ended, until the person chooses, and every other guardian's access ends until the person invites them again | Must | Launch | Built (**M-51**) |
| FR-EMG-01 | A card the owner writes of what someone helping them must know at once (allergies, conditions, medications, contacts, blood type, notes); only what is written is on it | Must | Launch | Built (**M-47**) |
| FR-EMG-02 | The card opens from a QR code with no account and no approval, in the reader's language for everything but the owner's own words, and says what Spine is | Must | Launch | Built |
| FR-EMG-03 | Every opening is logged (time and country, never an address) and the owner is mailed, at most once in fifteen minutes | Must | Launch | Built, but each server process counts the fifteen minutes for itself: after a restart, or with several instances, a second mail can come sooner |
| FR-EMG-04 | An optional code that holds the card as plain text, readable with no signal, said plainly to be readable by anyone who sees it and to hold only what fits | Should | Launch | Built |
| FR-PRF-02 | Another account can be let into one profile, as a guardian (reads and writes) or a viewer (reads), by an invitation code that works for someone with no account yet; the owner can pause, resume and end it, and ending it replaces the profile's key | Must | Launch | Built (**M-49**) |
| FR-PRF-03 | The account's people are listed and chosen on a page of their own; opening one saves the first and starts the screens over on the other's records, with no second password; the choice is remembered on the device | Must | Launch | Built |
| FR-PRF-04 | How many people an account can keep follows its plan (trial six, free one, Essential one, Premium one; the family plan six in all, over every account that shares it); a record is never removed because a plan ended | Must | Launch | Built |
| FR-EMG-06 | A person may keep official details (identification and health insurance numbers, a card number, organ donor, their own) with the card and choose one by one to put on it; none is on it unless chosen | Should | Launch | Built (**M-47**) |
| FR-EMG-07 | The card can be printed at the size of a bank card, front and back, with a code on it: on the front the code that opens the card online, or, for a card that is not online, on the back the code that holds the card itself | Should | Launch | Built (**M-47**) |
| FR-PRF-05 | The owner can correct a person's name and a child's birth date | Must | Launch | Built (**M-48**, **M-50**) |
| FR-EMG-08 | A card that is on and has not been saved or checked for a year is flagged to its owner in the app, and the owner is mailed once a year (neutral wording, no mention of what is on it) until they look at it | Should | Launch | Built (**M-47**) |
| FR-EMG-09 | The owner can replace a card's code if the printed one is lost: the old address stops opening at once and a new one is made; a code that holds the card itself cannot be replaced, and the page says so | Should | Launch | Built (**M-47**) |
| FR-EMG-05 | The owner turns the card off and its address stops opening; the interface says a card already seen may have been copied | Must | Launch | Built |

## Technical requirements

The hard parts are the key hierarchy, the approval-mode share handshake and the model credential path; everything else is conventional. Use an audited library (libsodium or equivalent) and never custom primitives.

### Encryption and keys

| ID | Requirement |
| --- | --- |
| TR-CRY-01 | Derive the master key on the client from the master password with Argon2id; authenticate with a separately derived value, so the password never reaches the server |
| TR-CRY-02 | Key hierarchy: account key, then one key per profile, then one data key per document; content encrypted with AES-256-GCM or XChaCha20-Poly1305 |
| TR-CRY-03 | Encrypt metadata too: titles, dates, tags, doctors, episodes, extracted fields, summaries and embeddings. Only opaque IDs, sizes and timestamps stay in plaintext |
| TR-CRY-04 | Recovery only through a user-held recovery key (printable kit). The operator has no recovery path, and the UI says so plainly at sign-up |
| TR-CRY-05 | New devices are enrolled from an existing device or with the master password; devices converge on the same records without the server reading them (SECURITY.md **M-38**) |
| TR-CRY-06 | Each account has an X25519 key pair, used to wrap profile keys for delegated access |
| TR-CRY-07 | Any access revocation rotates the profile key: data keys are re-wrapped with a new key that removed parties never held. Content someone already viewed cannot be recalled |

### Sharing

| ID | Requirement |
| --- | --- |
| TR-SHC-01 | Each share gets a random share key; the shared documents are sealed under it |
| TR-SHC-02 | Direct mode: the share key travels in the URL fragment (after #), which browsers never send to the server |
| TR-SHC-03 | Approval mode: the doctor's browser generates an ephemeral key pair and sends the public key with the request. On approval, the owner's app wraps the share key to that public key. A leaked link alone then opens nothing |
| TR-SHC-04 | Expiry and revocation delete the wrapped keys and the share bundle server-side. The UI states that content already viewed may have been copied |

### AI pipeline

| ID | Requirement |
| --- | --- |
| TR-AI-01 | All model calls start on the client: content is decrypted locally and sent over TLS to the relay, which forwards it to the model endpoint |
| TR-AI-02 | The provider is one of the implemented adapters (`vertex` and `anthropic` in `server/src/llm/adapters/`, run by the relay service; the device uses `relay`, in `core/src/llm/adapters/`), chosen by `SPINE_LLM_PROVIDER`; embeddings likewise (`none`, `vertex`, `relay`). `vertex` needs an explicit endpoint, region and project, never a global endpoint (residency is a property of the endpoint). A provider outside the EU is a transfer that needs its own legal basis (CR-GDPR-05). Zero data retention configured as listed below |
| TR-AI-03 | No model API key on the client. Model calls pass through a relay that holds the credentials, enforces per-user quotas, and does not store or log content |
| TR-AI-04 | Minimize each call: send only the pages needed, and mask identifiers such as a national ID number where extraction does not need them |
| TR-AI-05 | One embedding per document summary, computed once at ingestion and stored encrypted like the content; the client decrypts them into a local index. Only the query embedding is computed per search. Retrieval for chat runs on the device |
| TR-AI-06 | Doctor-side translation goes through the same relay, authorized by the share and limited to its expiry |
| TR-AI-07 | Self-hosted installs choose among the implemented adapters and set their own endpoint, region, project and key, and the person who runs the install is responsible for that choice and for the legal basis it needs (see Who is responsible). Another provider is one new file in `llm/adapters/` and one map entry; none is configurable without that (an OpenAI-compatible adapter is not built) |
| TR-AI-08 | The relay only passes requests through: it writes no records and no files (it keeps what the limits need, in the store's `usage` repository: the calls of a day and, with plans on, how much each account used, what its calls cost and, for two days, the ids that keep a page or a question from being counted twice). The client encrypts every result (extraction, summary, embedding, translation) before upload |
| TR-AI-09 | Send the minimum per call: one document or page for extraction, the top few retrieved snippets for chat, never the whole vault |
| TR-AI-10 | No cloud storage staging for model input; documents are split on the client and sent inline within the provider's request limits |
| TR-AI-11 | Imports run as a resumable client-side job queue that survives reloads, with visible progress |
| TR-AI-12 | Vector search runs on the device: encrypted embeddings are downloaded, decrypted into memory and searched by brute-force cosine similarity. No server-side vector database |
| TR-AI-13 | Hybrid search combines the local full-text index and vector results with reciprocal rank fusion |
| TR-AI-14 | Embeddings at reduced dimension (768) and quantized for storage |
| TR-AI-15 | Query text sent to the relay for embedding is treated like content: no logging, no retention |

**Where the code differs from these rows (checked against the code on 2026-10-26, the notes again on 2026-12-03).** The rows say what must hold; these do not yet, or hold differently:

- **TR-CRY-02:** the data key is one per sealed object (a segment of changes, a part of a snapshot, a file), not one per document ([key-hierarchy.md](key-hierarchy.md)).
- **TR-CRY-03:** the servers also hold in plaintext two things the records hold, which they use for mail: the account holder's own name and the dates of follow-up reminders (SECURITY.md **M-53**). Everything they can read is listed in the [privacy notice](legal/privacy.md#what-we-process-and-why).
- **TR-CRY-05:** built (SECURITY.md **M-41**): a new device signs in with the master password, a passkey set up to open the vault, or a one-time code from a device that is signed in. The new device holds the keys in memory only, as after any sign-in, so a reload asks again; there is no list of enrolled devices apart from the sign-ins the account page shows, and a device cannot be revoked in the cryptographic sense (the account key does not change), only signed out.
- **TR-CRY-06 and TR-CRY-07:** built (SECURITY.md **M-49**): the key pair seals a profile key to another account, and ending access replaces the profile key, re-sealing every data key, the profile record and each remaining grant in one step.
- **TR-AI-04:** masking identifiers such as a national ID number before a call is not built; the extraction prompt tells the model not to extract them.
- **TR-AI-11:** reading an upload resumes (confirming again reads what is still marked), and an upload the page was closed on is read again when the core next starts (`resumeStalledJobs`). A restore interrupted that way, and an upload whose file had not reached the vault, is marked failed. The queue is the app's own one-at-a-time limit and is not a persisted list: what resumes is what the rows say is unfinished.
- **TR-INF-03:** account mail carries a link and, for a sign-in, a changed setting or a waiting request, the time of the event (SECURITY.md **P8**); it never carries medical content.
- **TR-INF-04:** the backup of the vault is ciphertext; the backup of the accounts database is not encrypted by Spine, so it holds in plaintext what the servers can read, and no document.
- **TR-CLI-01:** the web app can be put on a home screen (a manifest and icons), but has no service worker on purpose: one would put a cache that can serve an old core in front of every route, share links included, so there is no offline use and the local index is not a cache the page keeps.
- **TR-CLI-02:** the strict content security policy is in place; the page's scripts and styles carry subresource integrity (not the worker, the WebAssembly files or lazily loaded chunks, which the attribute cannot cover); the build is the same files for the same commit and lists their hashes in `hashes.txt`, which the site serves and [verify-build.md](verify-build.md) compares with a build of your own. A release (a pushed `v*` tag) also publishes `hashes.txt` with a signed attestation of the commit; a build that is not a release has only the list its own site serves. What is not built: nothing in the page checks the hashes for you.

Model provider zero-retention setup, required before the first real user (the operator's part):

- [ ] Disable data caching on the cloud project
- [ ] Request the abuse-monitoring exception (prompt logging)
- [ ] Request-response logging left disabled
- [ ] No search grounding
- [ ] The relay calls only regional EU endpoints
- [ ] The relay runs in an EU region, with request logging limited to metadata (no bodies)
- [ ] The model tested on handwritten pages, with a stronger model as fallback for low-confidence pages

### Platform

| ID | Requirement |
| --- | --- |
| TR-INF-01 | Hosting in the EU; ciphertext blobs in object storage or files, metadata in the store behind the store interface |
| TR-INF-02 | Logs carry no content; IP addresses kept only as long as abuse prevention needs |
| TR-INF-03 | Transactional email never contains medical content, only a prompt to open the app |
| TR-INF-04 | Backups hold ciphertext only |
| TR-CLI-01 | One web codebase, shipped as an installable PWA. Local search index and caches encrypted at rest |
| TR-CLI-02 | A web client served by the operator could in principle be swapped for a malicious one. Mitigate with strict CSP, subresource integrity and reproducible builds with published hashes |
| TR-OSS-01 | Server and clients under AGPL-3.0, with a one-command self-host (Docker Compose) |
| TR-OSS-03 | Public security policy, vulnerability disclosure contact, and a public write-up of the key hierarchy and trust boundaries, all available at launch |
| TR-OSS-04 | Source code hosted on GitHub as the canonical repository, with issues and pull requests there; optional read-only mirror elsewhere |
| TR-OSS-05 | Public links to source, docs and security policy go through Spine's own domain, so the repository host can change later without breaking links |

## Compliance requirements

### Who is responsible

Whoever runs an instance is its controller and answers for it. For the hosted service that is its operator. For a self-hosted install it is the person or organisation that runs it, not the Spine project: the software offers choices, and the choice and its consequences are theirs. That covers the model provider and endpoint (for example `anthropic`, which sends content outside the EU or EEA, against `vertex` on an EU endpoint), the relay and where it runs, the mailer, hosting and backups, the trust anchors for signatures, the legal texts and operator contact, and the contracts and notices their own users are owed. The software does not stop a choice that needs a legal basis the operator has not got; it states what each setting sends where (`.env.example`, `docs/relay.md`, SECURITY.md), and the privacy notice and the record of processing must describe what the operator actually configured. Requirements below marked Operator are theirs in every case; the others describe what the software does so that they can be met.

What each feature, current and planned, must satisfy in law, with the source. GDPR binds from day one; MDR is avoided by design; the rest applies as the features arrive. **Each citation was looked up on the web on 2026-10-24 (see [References](#references) for what was read at the source and what only in secondary sources); a lawyer confirms them before launch** (the drafts are in [compliance/](compliance/) and [legal/](legal/); see its README for what is built, drafted or a contract still to sign). Status: **Built** is in the software, **Draft** is a text a lawyer reviews, **Operator** is the controller's own act (a contract, a setting), **Future** is for a feature not in the first release.

### Data protection (GDPR and Romanian law)

| ID | Requirement | Basis | Applies to | Status |
| --- | --- | --- | --- | --- |
| CR-GDPR-01 | Explicit consent for health data at sign-up, separate from accepting the terms, recorded with the version shown and asked again when a text changes | GDPR Art. 7, 9(2)(a) | Sign-up, `legal.ts` | Built |
| CR-GDPR-02 | Privacy notice: controller, purposes, recipients (including the model provider and the relay), transfers, retention, rights | GDPR Art. 12 to 14 | `docs/legal/privacy.md` | Draft |
| CR-GDPR-03 | Data protection impact assessment before launch; health data and new technology make it mandatory | GDPR Art. 35 | `compliance/dpia.md` | Draft |
| CR-GDPR-04 | Record of processing activities | GDPR Art. 30 | `compliance/ropa.md` | Draft |
| CR-GDPR-05 | Processing agreements with hosting, model, relay-hosting and email providers. Which provider is used is the operator's choice. One outside the EU or EEA (for example the `anthropic` adapter) is a transfer: the operator needs a basis under Chapter V before using it, and their privacy notice names it. The hosted service's operator and every self-hosting operator decide this for their own instance | GDPR Art. 28, 44 to 49 | Each provider | Operator |
| CR-GDPR-06 | Access, rectification, erasure and portability served in the app, since the operator cannot decrypt: full export, editing, account deletion that destroys keys | GDPR Art. 15 to 17, 20 | Export, edit, `POST /api/account/delete` | Built |
| CR-GDPR-07 | Security of processing and data protection by design: client-side encryption, ciphertext-only backups, no content in logs, minimal model calls | GDPR Art. 25, 32 | The vault, the relay, `SECURITY.md` | Built, maintained, except that the backup of the accounts database is not ciphertext (see the note on TR-INF-04) |
| CR-GDPR-08 | Breach procedure: notify the supervisory authority within 72 hours; users need not be told when the data was unintelligible to others | GDPR Art. 33, 34(3)(a) | `compliance/breach-procedure.md` | Draft |
| CR-GDPR-09 | Storage limitation: shares expire, revoked shares and expired bundles are deleted, deleting an account removes its vault | GDPR Art. 5(1)(e) | Share sweep, account deletion | Built |
| CR-GDPR-10 | No decision with legal or similar effect made by automated means; health-data profiling needs explicit consent or a legal basis. Links, episodes and extractions are proposals the owner confirms | GDPR Art. 22; Law 190/2018 Art. 3(1) (health data: automated decisions and profiling need explicit consent or an express legal provision) | Linking, episodes, extraction | Built |
| CR-GDPR-11 | What a share records about its recipient (the country worked out from their address, the note and public key they send when they ask to open a link, and which document they opened) is personal data of that visitor: the address itself is not kept, the shared page says what is recorded, only what the owner's log needs is kept, and the owner can see it | GDPR Art. 6(1)(f), 13, 14 | Share access log | Draft |
| CR-GDPR-12 | A doctor who receives a share becomes a controller of what they download or copy; the terms say that revocation cannot recall what was viewed | GDPR Art. 4(7); terms | Sharing | Draft |
| CR-GDPR-13 | Assess whether a data protection officer is required once processing is at scale | GDPR Art. 37 | Operator | Future |
| CR-GDPR-14 | No registration or authorisation with the Romanian authority is needed; the record and the DPIA are shown on request | Law 129/2018 (repeals Law 677/2001); ANSPDCP FAQ and decision (see References) | Operator | n/a |
| CR-EPR-01 | Storing information on a person's device: Art. 5(3) applies to any storage on the terminal, not only cookies, with no minimum duration or size (EDPB Guidelines 2/2023, points 35-38). Only what is strictly necessary for a service the person explicitly asked for is exempt, so no consent banner is needed for: the owner's sign-in cookie, a one-year browser cookie (`HttpOnly`, a random value the server keeps only hashed) that lets the service mail the owner about a sign-in from a browser it has not seen (whether that counts as strictly necessary is for the lawyer to confirm; the privacy notice names it), and what a recipient's browser keeps for the tab (the key from the link, and the key pair made to ask to open a link, in `sessionStorage`). Information the page keeps and reads only inside the device is not a "gaining of access" (point 44). There is no other cookie or tracker; any non-essential one needs the person's consent first | ePrivacy Directive 2002/58/EC Art. 5(3); Law 506/2004 Art. 4(5) (information, and the choice to refuse) and 4(6)(b) (exempt when strictly necessary for a service the user expressly requested). Law 219/2026 (Official Gazette 964 of 19 November 2026, in force since 22 November 2026; sites comply by 22 March 2027) tightens consent: refusing as easy as accepting on the first layer, nothing ticked beforehand, withdrawing as easy as giving, proof of consent kept; what is strictly necessary stays exempt, so it changes nothing while Spine sets nothing else (read in law firms' summaries, see References) | Web app | Built (none non-essential) |

### Medical device, AI and health data

| ID | Requirement | Basis | Applies to | Status |
| --- | --- | --- | --- | --- |
| CR-MDR-01 | Written intended purpose: storage, organization, translation and sharing, with no medical purpose | MDR Art. 2(1); MDCG 2019-11 Rev.1 (June 2025); Court of Justice, C-427/24, 2 July 2026: software whose sole purpose is archiving, collecting and transmitting data, like patient medical data storage software, is not a medical device (para. 45), and what the software objectively does counts, not only how it is labelled (para. 28) | `docs/legal/purpose.md` | Draft |
| CR-MDR-02 | Marketing copy, store text and chat guardrails reviewed against that purpose; the chat declines interpretation | MDR Art. 7; FR-CHAT-02 | Chat, site | Built (chat), Operator (copy) |
| CR-MDR-03 | Match reasons, episode titles and reminders only restate what documents say | MDCG 2019-11; FR-ORG-08 | Linking, episodes | Built |
| CR-AI-01 | Model-written text is labelled as such (`AiLabel`, the chat says so) | AI Act Art. 50 (applies since 2 August 2026; the AI Omnibus, Regulation (EU) 2026/1744, left the transparency duties as they were) | Summaries, chat, shared page | Built |
| CR-AI-02 | Staff and operators know what the AI features do and cannot do (AI literacy). Keeping Spine out of the medical-device class also keeps it out of the AI Act's high-risk class for medical devices | AI Act Art. 4; Art. 6(1) and Annex I (high-risk obligations for products under Annex I moved by the AI Omnibus to 2 August 2028) | Operator | Operator |
| CR-EHDS-01 | No claim of interoperability with clinic or national EHR systems; if one is made, the wellness-app label and registration apply | Regulation (EU) 2025/327 Art. 47 (label, only for wellness apps that claim interoperability with EHR systems), Art. 48 (sharing into an EHR needs the user's consent), Art. 49 (EU registration database); application dates in its Art. 105 | Marketing | Operator |
| CR-SIG-01 | A digital signature is shown as "verified" only when its certificates chain to an authority the operator named (EU trusted list for qualified providers) and the file's bytes match. It says nothing about legal effect or the signing time beyond what the file states; revocation is checked only against lists inside the signature (a certificate revoked before the signing is not verified), and is unknown otherwise | eIDAS Regulation (EU) 910/2014 as amended by 2024/1183, Art. 22 (trusted lists); Implementing Decision (EU) 2025/2164 (trusted list template, applies from 29 April 2026) | Signature check, `SPINE_TRUST_ANCHORS_DIR` | Built, operator supplies anchors |
| CR-TR-01 | Terms state that translations and extractions are aids and the original document prevails | Liability; terms | Terms | Draft |

### Operating the service

| ID | Requirement | Basis | Applies to | Status |
| --- | --- | --- | --- | --- |
| CR-CRA-01 | Vulnerability handling and reporting process, a public contact, advisories; full obligations later | Cyber Resilience Act (EU) 2024/2847: Art. 14 reporting of exploited vulnerabilities and severe incidents applies since 11 September 2026 (early warning in 24 hours, notification in 72); most other obligations from 11 December 2027; the Commission's guidance of 27 July 2026. Whether it binds depends on whether the product is made available in the course of a commercial activity | `SECURITY.md` | Draft |
| CR-CON-01 | Operator identity and contact on the service, and terms in plain language | E-commerce Directive 2000/31 Art. 5; Law 365/2002 Art. 5 (name, seat, contact, fiscal code and tariffs made permanently and freely accessible; read on the legislation portal on 2026-12-12) | Site, `SPINE_OPERATOR_*` | Operator |
| CR-ADR-01 | A Romanian trader that sells online shows ANPC's SAL pictogram on its home page, linked to ANPC's SAL page, and tells a consumer whose complaint it could not settle, on paper or another durable medium, that they can turn to an alternative dispute resolution body. The public pages show ANPC's own image (201 by 50, SHA-1 `cff06edeb530afa7ddf5fde0a23522acf1803901`, the file ANPC publishes, though the order names 250 by 50) wherever a seller is named, since that seller is who sells; the terms say where to complain and name SAL. The link to the EU's ODR platform the order once required is gone: the platform closed on 20 July 2025 | ANPC Order 449/2022 Art. 2(1) to (3), as amended by Order 270/2026 (Official Gazette 420 of 19 May 2026); OG 38/2015 Art. 25(1) to (3) (Art. 25(1) and (2), the SAL body on the site and in the terms, bind a trader that commits to use SAL); Regulation (EU) 2024/3228 (ODR repealed) | Public footer (`SalBadge`), terms ("Complaints") | Built (the pictogram and the terms); the written answer to an unsettled complaint is the operator's |
| CR-DSA-01 | Spine stores what people put in it at their request, so it is a hosting service; it does not show that content to a potentially unlimited number of people, so it is not an online platform (and the platform duties would not bind a micro or small enterprise anyway). Duties at any size: one point of contact for authorities and for users, with the languages it answers in; terms that say what is not allowed and how content is moderated; a way for anyone to report illegal content by electronic means, with a confirmation and a decision; a statement of reasons to the person whose content or account is restricted. The terms say each; content is encrypted, so nothing is moderated by software | Regulation (EU) 2022/2065 (Digital Services Act) Art. 3(g)(iii), 3(i), 3(k), 11, 12, 14, 16, 17, 19 | Terms ("Contact, and reporting illegal content", "What you must not do", "Ending"); `SPINE_OPERATOR_CONTACT` | Built (the texts); answering reports is the operator's |
| CR-DSA-02 | A provider of intermediary services established in Romania notifies ANCOM, the Digital Services Coordinator, within 45 days of starting | Law 50/2024 Art. 5 | Operator | Operator (the hosted service's notice was sent on 2026-12-12) |
| CR-DATA-01 | A data processing service lets its customers switch: a written contract that gives a notice period of at most two months, a transition of at most 30 days, an exhaustive list of the data that can be exported, at least 30 days to retrieve it, its erasure afterwards and the charges; from 12 January 2027 no switching charge at all. "Customer" includes a consumer and there is no exemption for a small provider; whether a consumer's records service is a "data processing service" (on-demand network access to a shared pool of computing resources) is for the lawyer to confirm. The terms say the export is free at any time with no notice, list what it holds and leaves out, and give two months' notice and thirty days to export if the operator ends an account or the service | Regulation (EU) 2023/2854 (Data Act) Art. 2(8), 2(30), 23, 25, 29, 31; applies since 12 September 2025 (Art. 50) | Terms ("Taking your records elsewhere"); export | Draft (the lawyer confirms that it applies) |
| CR-ACC-01 | Check whether accessibility requirements apply to the service (micro-enterprise service providers are exempt) | Directive (EU) 2019/882, applies since 28 June 2025; microenterprises (fewer than 10 people and turnover or balance sheet up to EUR 2 million) providing services are exempt; transposed in Romania by Law 232/2022, whose Art. 4(5) exempts microenterprises providing services (read on the legislation portal on 2026-12-12) | Web app | Operator |
| CR-NIS-01 | Check whether the operator is in scope as an essential or important entity | Directive (EU) 2022/2555; Romania: Emergency Ordinance 155/2024 approved by Law 124/2025, with registration with DNSC (Orders 1/2025 and 2/2025) | Operator | Operator |

### Features outside the first scope

| ID | Requirement | Basis | Applies to | Status |
| --- | --- | --- | --- | --- |
| CR-FAM-01 | A child's profile is managed by a guardian; no own account under 16 without guardian consent | GDPR Art. 8(1) (16 is the age unless a state lowers it; Romania has not, and Law 190/2018 has no such article); a 2025 bill on online services for under-16s passed the Senate and is not confirmed as law | Family profiles | Built (the guardian's invitation is the consent, **M-50**; the lawyer confirms) |
| CR-FAM-02 | At 18, guardian access continues only with the new adult's consent; access is paused until they choose, and the profile key is rotated | GDPR Art. 6, 9; TR-CRY-07 | Promotion at 18 | Built (**M-51**; the person takes the step themselves) |
| CR-FAM-03 | Lawyer review of a minor's rights over their own medical data, including whether some records may be hidden from guardians before 18 | Law 46/2003 (patient rights: the legal representative's consent, and the patient's involvement as far as they can understand); Order 386/2004; Civil Code | Teen access | Future |
| CR-DEL-01 | Delegating a profile to another account is a disclosure the owner chooses; the delegate's rights and the owner's right to revoke are stated, and each grant is logged | GDPR Art. 6, 9(2)(a), 26 if roles are joint | Delegation | Built (**M-49**; the server keeps a line for each grant after it ends, which the owner is not shown) |
| CR-EMG-01 | The emergency card is data the owner chooses to expose without approval: consent for that exposure is explicit, a scan is logged and notified, and the offline QR (data in the code) warns that anyone who sees the code reads the card | GDPR Art. 9(2)(a), 25, 32 | Emergency card | Built (the owner turns it on after being told who can read it; the lawyer confirms the consent wording) |
| CR-REM-01 | Reminders restate the document, hold no medical text on the lock screen and are the owner's to switch off | GDPR Art. 5(1)(c); MDCG 2019-11 | Reminders | Built (**M-53**) |
| CR-PAY-01 | A paid tier: price, renewal and cancellation shown before purchase, 14-day withdrawal right and digital-content rules, a processor agreement with the payment provider | Consumer Rights Directive 2011/83 art. 9, 11a, 13, 14, 16, as OUG 34/2014 (art. 11^1 for the withdrawal button, since 19 June 2026); Fiscal Code art. 319, 330 for the invoice; Digital Content Directive (EU) 2019/770; GDPR Art. 28 | Subscription | Draft (pricing page, terms and privacy notice say it; the agreements with the billing service and the payment provider are the operator's to sign; a withdrawal ends the plan at once and is not refused, and the part kept is by time. A plan and a top-up are withdrawn from online as art. 11^1 asks, by a button on the account page that opens the billing service's page: the articles are in [billing.md](billing.md#the-law-the-invoice-and-the-withdrawal-rest-on)) |
| CR-PAY-02 | Invoices and VAT by who buys and where: the mention on the invoice, the turnover and the 10,000 EUR watched, e-Factura within five working days, the documents kept for the time the accounting law sets | Fiscal Code art. 278, 278^1, 310, 316, 317, 319, 325; OUG 120/2021 art. 10, 10^1; Law 82/1991 art. 25: read in [billing.md](billing.md#the-law-the-invoice-and-the-withdrawal-rest-on) | The billing service | Operator (the accountant confirms the reading, whether invoices to people in other EU countries go to e-Factura, and whether the registration of art. 317 is already due for services bought from other EU countries) |
| CR-PAY-03 | Selling to a company: its tax code on the invoice, reverse charge where it is in another EU country, and the withdrawal right not promised as the law's where the law gives none. The plans on sale are for people | Fiscal Code art. 278(2), 307(2), 317, 319(20) f) and m), 325; OUG 34/2014 art. 2, 3: the same section | Plans for companies | Future |
| CR-CLI-01 | A clinic's records kept for its app: the clinic decides why and how its patients' data is used, so it is the controller, and whoever runs Spine processes it on its behalf, under the clinic or under the app's maker. That takes a written contract with the terms of Art. 28(3) (documented instructions, confidentiality, security, other processors only with authorisation, help with people's requests and with breaches, deletion or return at the end, proof on request), a record of that processing, notice of a breach to the controller without undue delay, and a check on whether a data protection officer is needed for health data at large scale. Sealing the records lowers the risk and does not take them out of the GDPR | GDPR Art. 4(7), 4(8), 9(2)(h), 28, 30(2), 32, 33(2), 37(1)(c), read on 2027-01-01; the Data Act's rules on switching as in CR-DATA-01 | [Clinic backbone](clinic-backbone.md) | Operator (the contract is for a lawyer to draft, as is who stands in which role when the clinic comes through an app) |
| CR-MOB-01 | Store listings and privacy forms match the privacy notice and the intended purpose | Store policies; GDPR Art. 13; MDR Art. 7 | Mobile apps | Future |
| CR-ENC-01 | An attested confidential-computing relay (so the relay could be said not to see content) is a security measure to be described in the notice and the DPIA when it replaces the current relay | GDPR Art. 25, 32, 35 | Relay | Future |

### References

How these were checked: Law 190/2018, Emergency Ordinance 34/2014 and the Fiscal Code were opened on the legislation portal (the last two on 2026-11-28 and again on 2027-01-01, with the articles quoted in [billing.md](billing.md#the-law-the-invoice-and-the-withdrawal-rest-on)); Law 365/2002 Art. 5, Law 506/2004 Art. 4(5) and Law 46/2003 come from unofficial copies and press, with the portal link given where a search returned it; the dates and scope of the AI Act, the Cyber Resilience Act, the EHDS, eIDAS, NIS2 and the accessibility directive come from law-firm analyses and the Irish national cybersecurity centre, because the EUR-Lex pages would not load for the tool that did the checking. Article numbers of the EU instruments that no source confirmed are left out rather than guessed; open the EUR-Lex text before relying on one.

EU instruments (official text):

- GDPR, Regulation (EU) 2016/679: https://eur-lex.europa.eu/eli/reg/2016/679/oj (Art. 4, 9, 17, 28, 30, 32, 33 and 37 read on 2027-01-01 at https://publications.europa.eu/resource/celex/32016R0679; Art. 8: https://gdpr-text.com/ro/read/article-8)
- Medical Devices Regulation (EU) 2017/745: https://eur-lex.europa.eu/eli/reg/2017/745/oj
- AI Act, Regulation (EU) 2024/1689: https://eur-lex.europa.eu/eli/reg/2024/1689/oj
- European Health Data Space, Regulation (EU) 2025/327, published in the Official Journal on 5 March 2025: https://eur-lex.europa.eu/eli/reg/2025/327/oj
- eIDAS, Regulation (EU) 910/2014: https://eur-lex.europa.eu/eli/reg/2014/910/oj; amended by Regulation (EU) 2024/1183; trusted list template, Implementing Decision (EU) 2025/2164: https://eur-lex.europa.eu/eli/dec_impl/2025/2164/oj
- Cyber Resilience Act, Regulation (EU) 2024/2847: https://eur-lex.europa.eu/eli/reg/2024/2847/oj
- NIS2, Directive (EU) 2022/2555: https://eur-lex.europa.eu/eli/dir/2022/2555/oj
- ePrivacy Directive 2002/58: https://eur-lex.europa.eu/eli/dir/2002/58/oj
- Consumer Rights Directive 2011/83: https://eur-lex.europa.eu/eli/dir/2011/83/oj (Art. 2 read on 2027-01-01 at https://publications.europa.eu/resource/celex/32011L0083); Directive (EU) 2023/2673, which adds Art. 11a, the withdrawal function: https://publications.europa.eu/resource/celex/32023L2673
- Digital Content Directive (EU) 2019/770: https://eur-lex.europa.eu/eli/dir/2019/770/oj
- E-commerce Directive 2000/31: https://eur-lex.europa.eu/eli/dir/2000/31/oj
- VAT Directive 2006/112/EC (art. 79, art. 226 point (8), read on https://www.legislation.gov.uk/eudr/2006/112/article/226): https://eur-lex.europa.eu/eli/dir/2006/112/oj; Directive 2008/8/EC (art. 44, 196, 262 as it wrote them): https://publications.europa.eu/resource/celex/32008L0008
- Court of Justice, 8 October 2020, C-641/19, EU v PE Digital GmbH (the part of the price kept on a withdrawal is by time, on the whole contract's price): https://curia.europa.eu, read in a law journal's account
- European Accessibility Act, Directive (EU) 2019/882: https://eur-lex.europa.eu/eli/dir/2019/882/oj
- Digital Services Act, Regulation (EU) 2022/2065: https://eur-lex.europa.eu/eli/reg/2022/2065/oj (Art. 3, 11, 12, 14, 16, 17 and 19 read on 2026-12-16 in the Official Journal text as mirrored at https://lawplayer.com/eu/act/32022R2065, because EUR-Lex would not load for the tool)
- Data Act, Regulation (EU) 2023/2854: https://eur-lex.europa.eu/eli/reg/2023/2854/oj (Art. 2, 23 to 31 and 50 read on 2026-12-16 at https://lawplayer.com/eu/act/32023R2854/section/chapter-6, for the same reason)
- Regulation (EU) 2024/3228, repealing the ODR Regulation (the platform closed on 20 July 2025): https://eur-lex.europa.eu/eli/reg/2024/3228/oj
- Court of Justice, 2 July 2026, C-427/24 (software that only archives, collects and transmits patient data is not a medical device): https://curia.europa.eu

Romanian law (legislation portal):

- Law 190/2018 of 18 July 2018, implementing the GDPR (Official Gazette 651 of 26 July 2018); Art. 3(1) health data in automated decisions and profiling, Art. 3(2) public health: https://legislatie.just.ro/Public/DetaliiDocumentAfis/220052
- Emergency Ordinance 34/2014 on consumers' rights in contracts with traders (transposes Directive 2011/83), art. 2, 3, 6, 9, 11^1, 13, 14, 16, consolidated: https://legislatie.just.ro/Public/DetaliiDocument/307805
- Fiscal Code, Law 227/2015, art. 278, 278^1, 307, 310, 315, 316, 317, 325 (where a sale is taxed, the small-business exemption, registration) and art. 286, 287, 319, 330 (what an invoice says, discounts, the correcting invoice), consolidated: https://legislatie.just.ro/Public/DetaliiDocument/171282
- Emergency Ordinance 120/2021 on e-Factura, art. 2, 10, 10^1, consolidated, read on 2027-01-01: https://legislatie.just.ro/Public/DetaliiDocument/247243
- Accounting Law 82/1991, art. 25 (how long invoices are kept), consolidated, read on 2027-01-01: https://legislatie.just.ro/Public/DetaliiDocument/94309; changed by Law 36/2023: https://legislatie.just.ro/Public/DetaliiDocument/263884
- Law 365/2002 on electronic commerce (republished), Art. 5: https://legislatie.just.ro/Public/DetaliiDocumentAfis/77218
- ANPC Order 449/2022 on the SAL pictogram, consolidated: https://legislatie.just.ro/Public/DetaliiDocument/257649; amended by ANPC Order 270/2026 (Official Gazette 420 of 19 May 2026): https://legislatie.just.ro/Public/DetaliiDocument/310590 (both read on 2026-12-16); the pictogram, downloaded from https://anpc.ro and compared byte for byte on 2026-12-16
- Government Ordinance 38/2015 on alternative dispute resolution, Art. 25 (the text as published in Official Gazette 654/2015, read on 2026-12-16 at https://legeaz.net/monitorul-oficial-654-2015/og-38-2015-solutionarea)
- Law 50/2024 (the Digital Services Act in Romania; ANCOM is the coordinator), Art. 5: https://legislatie.just.ro (search "Legea 50/2024")
- Law 232/2022 on accessibility of products and services, Art. 4(5): https://legislatie.just.ro (search "Legea 232/2022"; read on 2026-12-12)
- Law 219/2026 amending Law 506/2004 (cookies), read only in law firms' summaries: https://www.hmpartners.ro/post/romania-tightens-its-cookie-rules-what-law-no--2192026-changes-and-what-websites-must-do-by-22-march and https://startupcafe.ro/noile-reguli-pe-internetul-romanesc-un-avocat-explica-modificarile-aduse-de-legea-nr-219-2026-111683
- Law 506/2004 on privacy in electronic communications, Art. 4(5): consolidated text on https://legislatie.just.ro (search "Legea 506/2004"); enforcement examples: https://startupcafe.ro/agentie-online-de-turism-amendata-pentru-cookie-urile-de-pe-site-ce-lege-a-incalcat-88031
- Law 46/2003 on patients' rights (consolidated copy of 20.11.2023; the current form is on the portal): https://audit.ms.ro/media/documents/LEGE_Nr._46_2003_forma_la_data_de_20.11.2023.pdf
- Law 129/2018 (repeals Law 677/2001) and the ANSPDCP decision repealing its acts: https://dataprotection.ro/servlet/ViewDocument?id=1479; ANSPDCP FAQ: https://www.dataprotection.ro/servlet/ViewDocument?id=1650
- Emergency Ordinance 155/2024 approved by Law 124/2025 (NIS2): analysis at https://cms.law/en/rou/legal-updates/romania-expands-scope-of-nis2-implementation and https://www.cliffordchance.com/briefings/2025/12/navigating-nis2-cybersecurity-compliance-obligations-for-romanian-companies.html

Analyses used for dates and scope:

- AI Act Art. 50 in force since 2 August 2026, AI Omnibus Regulation (EU) 2026/1744: https://www.goodwinlaw.com/en/insights/publications/2026/08/alerts-technology-dpc-eu-ai-act-transparency-obligations-now-in-force
- CRA reporting from 11 September 2026: https://www.mccannfitzgerald.com/knowledge/data-privacy-and-cyber-risk/cyber-resilience-act-reporting-obligations-apply-from-11-september-2026 and https://ncsc.gov.ie/cra/
- EHDS wellness applications, Art. 47 to 49: https://www.insideprivacy.com/digital-health/ehds-series-4-the-european-health-data-spaces-implications-for-wellness-applications-and-medical-devices/
- MDCG 2019-11 Rev.1: https://openregulatory.com/mdcg/mdcg-2019-11 (the guidance itself is on the European Commission's health site)
- Age of digital consent in Romania (16): https://childreninthedigitalworld.twobirds.com/home/romania and https://www.linklaters.com/en/insights/data-protected/data-protected---romania
- European Accessibility Act exemptions: https://www.taylorwessing.com/en/interface/2025/accessibility/key-eu-accessibility-act-exemptions-and-the-challenges-they-pose
- ANSPDCP, the Romanian supervisory authority: https://www.dataprotection.ro

## Open decisions

- [x] Model credential path: a relay holds the credentials (provider tokens cannot be scoped per user)
- [x] Model provider: one of the implemented adapters, chosen by configuration, with regional endpoints and the zero-retention setup above
- [x] Licence: AGPL-3.0-only for everything (`LICENSE`); a mobile app is not in the first release
- [ ] Whether the relay moves into an attested confidential-computing enclave, and when
