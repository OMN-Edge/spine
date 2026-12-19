# Apps that work with Spine

How a clinic's own app (a dental practice's records, a clinic's front desk) works with Spine: "Sign in with Spine", what it may do, how it should look and read to the people who use it, and the exact protocol. It is written for whoever builds such software, and is the whole of what they need; nothing here depends on Spine's code. What Spine itself does with it is in [doctors.md](doctors.md), and the security entries are SECURITY.md **M-60** and **M-61**.

## What an app can do

1. **Sign people in with Spine.** A patient or a doctor presses "Sign in with Spine" in the app; Spine asks them what the app may have, each a tick they can take off; the app gets an ID token that says who they are (OpenID Connect, with PKCE). An app is registered with Spine first, and a person at Spine opens it before anyone can sign in to it.
2. **Get what the person ticked, and nothing else.** Their email address, their name and date of birth, their allergies, medicines and conditions as their emergency card has them, a doctor's practice on Spine. What only the person's device can read (the name, the health summary) comes sealed to the app's own key; Spine's server carries it and cannot read it.
3. **Send each visit's documents.** If the person ticks it, their device makes an inbox for the app and gives the app its address, sealed with the rest. After a visit, the app sends what it was: its documents (a PDF, a treatment plan, X-rays as images), or its data as a record (what was done, the doctor, the findings, with or without a PDF), sealed so that only the person's devices open them and signed with the app's key, or with a cabinet's own key that the app vouches for, so that the app's server only forwards what the clinic's staff wrote in their browsers and cannot read it. A large file (a CBCT scan) goes as a study, in resumable pieces, kept as it came and taken in by the person. A visit can correct an earlier one, a cabinet the patient starts visiting later can send their history in a window the patient opens, and the app learns what became of each delivery from its feed. The device takes visits in the next time Spine is open, into the records that were open when the person allowed the app, and reads a PDF as it reads any upload.
4. **Get a link for an appointment, when it is booked.** If the person ticks it, the app sends them to Spine when they book; they give a link to their records that opens two hours before the appointment and ends two hours after it, and the app gets its address sealed to its own key. Spine's server gives nothing of the link outside that time.
5. **Connect the patient with their doctor on Spine.** When the app knows which doctor the appointment is with (the doctor signed in to the app with Spine), it can name them; Spine offers the patient a tick to connect, and conversations then happen in Spine, not in the app.

6. **Take files from the patient, for the clinic to review, and show the patient their chart.** A patient the app signed in its own way (an email code is enough, with no Spine account) sends the clinic a file from their device: it waits in the clinic's drop box until a person of the clinic accepts it into a file or rejects it, and never reaches the clinic's records otherwise ([clinic-backbone.md](clinic-backbone.md#9-deposits-from-patients)). A patient who signs in with Spine can also read a copy of what the clinic's care team chose to show them, sealed to a key their own device made from their Spine account and handed to the app's page through that device, which the app's server passes on and cannot open ([clinic-backbone.md](clinic-backbone.md#10-a-patients-copy)). Spine is told neither who the patient is nor whose file or copy is whose; the app's server opens the session and tells its patient what became of what they sent.

An app **cannot** read anything in a person's Spine except a link they give it, cannot find a person, cannot connect without the person signing in, and has no conversations of its own. A person ends what they allowed at any time, in Spine under Account; from then on the app cannot sign them in, and everything it sends to their inbox is refused.

## How the app should look and read

The patient meets Spine's name in the app, and the doctor uses the app all day. These rules keep both of them clear about what happens where.

- **The button says what it does.** "Sign in with Spine" where the app signs people in; "Connect your Spine" on a patient's file when they are already signed in another way. Never "sync", "import" or "export".
- **Say what goes where, in the person's words.** "Send to the patient's Spine", not "sync". After sending: "Sent to Sofia's Spine. It appears there the next time she opens it."
- **The person connects, never the clinic.** Never offer to look a patient up in Spine, invite a patient by e-mail to "join", or fill anything in from Spine that the person did not tick.
- **Show the connection on the patient's file**, as a state: "Spine: connected on 9 December", and "Spine: disconnected by the patient" when a send is refused with 404 while the app is open on Spine (step 3), or a sign-in fails because the person ended it. A disconnected file offers nothing but signing in again.
- **Ask for a link when the appointment is booked**, and say what the patient will see: "Spine will ask you for a link to your records for this appointment. It opens two hours before and ends two hours after." Never promise the link: the person may say no.
- **Open a link the way a link is opened**: in the browser, in a tab of its own, from the time it opens. Do not copy what it shows into the app's own records unless the doctor does it by hand, as they would from paper.
- **Use Spine's name as a word, not a logo.** Write "Spine" in the app's own type and colours. Do not use Spine's mark, its colours as the app's, or wording that makes the app look like part of Spine ("Spine Clinic"). The app is the clinic's; Spine is where the patient keeps their documents.
- **Not for emergencies.** Nothing the app sends to Spine is read by anyone at Spine, and a patient may open it days later. Do not use it for anything urgent, and say so where staff could think otherwise.
- **Keep secrets like passwords.** The app's private keys, its client secret, and each inbox's token are stored encrypted at rest, never shown, never logged, and never sent anywhere but the Spine server they came from.

## The protocol

Everything is JSON over HTTPS to one Spine server, except the token request, which is a form (RFC 6749). The routes an app calls answer pages of any origin and take no cookie, so the app may be a web page. Spine publishes what it supports at `/.well-known/openid-configuration`.

The cryptography is libsodium's (any binding: `libsodium-wrappers` in JavaScript, `pynacl` in Python, `sodium-native`, `libsodium` itself). Every byte string on the wire is base64url without padding.

### 1. Registering the app, and its keys

Register the app in Spine at `/clinic-apps`, signed in to an account of whoever builds it: its name as patients and doctors know it, a contact, and one to five addresses it sends people back to (https; `http://localhost` while it is built). Tick "It runs on a server and can keep a secret" for an app with a server: it gets a client secret, shown once. An app in a page or on a phone proves itself by PKCE alone. The page gives the app its `client_id`.

The page makes the app's two key pairs in the browser, on the developer's own device:

- a signing key pair, Ed25519 (`crypto_sign_keypair`): what every visit the app sends is signed with;
- a box key pair, X25519 (`crypto_box_keypair`): what a person's device seals to the app.

Spine is sent only the public halves. The private halves are in a key file the page offers, `spine-app-keys-<name>.json` (`sign.private` is libsodium's 64-byte secret key, `box.private` 32 bytes, both base64url); the app cannot be registered until the developer says the file is saved. Put it with the app's other secrets on its server. For an account with a second step at sign-in, the page can also keep a copy of the file sealed under the account's key, which Spine cannot open: "Save the key file again" downloads it from any device signed in to that account.

A person at Spine opens the app before anyone can sign in; a change to its name, contact or addresses waits for them again. The keys are not edited with the rest: "Replace the keys" makes new ones the same way, for a file that was lost or may be in someone else's hands. The account's address is sent a mail saying so, and the app waits for a person at Spine, who is told its keys changed, and everyone who allowed it approves it again in the permission window: a person's device pins the app's signing key when they allow it, and opens nothing signed with another, so an inbox made before the new keys refuses every visit until the patient allows the app again, which makes a new inbox pinned to the new key. Any change of the app's name, contact, return addresses or keys counts up its version, and once it is open again a returning patient whose approval is of an earlier version is answered `consent_required` by the silent sign-in and meets the window. Until a person at Spine opens it again, every inbox route answers `404` for every patient, as for one who disconnected (step 3). Losing the keys loses no records, only that: what people's devices sealed to the old box key and the app had not opened yet.

#### When its developer's account is deleted

The app outlives the account that registered it. Deleting that account removes the person (their address, their sign-ins, what they allowed any app as a patient, the codes they made) and the copy of the key file sealed under their account key, which nobody else could open; the app stays, with its keys, its version, what people allowed it, the inboxes made for it, its clinics and everything they keep, its counts and its events. It goes on working for its clinics and patients with the keys its server holds, and nobody can change its name, contact, addresses, keys or secret until a person at Spine with the support job gives it to another account: on the admin page (Support › Clinic apps, "Give it to an account", for an app that is open or waits for review) or with `npm run cli -- give-app <client_id> <email>`. The account must exist with its address confirmed. It is sent a mail, finds the app on its `/clinic-apps` page and changes it from then on as its developer; if it does not have the key file and the secret, it replaces them there (above), and people approve the app again. Until then the app waits, open or closed as it was: the support job can still close one that misbehaves. `server/src/__tests__/apps.test.ts` ("a clinic app whose developer's account is deleted") checks it through the app, and `core/src/__tests__/practice-store.test.ts` and `app-owner-in-place.test.ts` the store, on SQLite and Postgres.

### 2. Signing a person in

Send the person to `https://<server>/connect-app` with:

| Parameter | Value |
| --- | --- |
| `response_type` | `code` |
| `client_id` | the app's id |
| `redirect_uri` | one of the addresses it registered, exactly |
| `scope` | `openid` and any of `email`, `profile` (name and date of birth), `health` (allergies, medicines, conditions), `visits` (an inbox for visits), `links` (links for appointments), `practice` (a doctor's practice), `clinic` (a person of the clinic, working in its own records on the backbone: [clinic-backbone.md](clinic-backbone.md); signed in from their own page, never by the app's server, and never with a patient's scope: [clinic-backbone.md, step 1](clinic-backbone.md#1-a-session)), separated by spaces. (Sending the clinic files needs no scope: the app's server opens the session, [clinic-backbone.md, "Deposits from patients"](clinic-backbone.md#9-deposits-from-patients).) |
| `state` | a random value the app keeps, to match the answer to the request |
| `nonce` | a random value, which comes back in the ID token |
| `code_challenge`, `code_challenge_method` | PKCE: `S256` only |
| `spine_doctor` | optional: the address of the doctor's practice (`slug` in their ID token), to offer the patient a tick to connect with them |
| `page_key` | optional, for an app with a secret: the public half of a key pair the app's page made for this sign-in (32 bytes, base64url), when the page will show the patient their copies of the chart: their device seals the key for those copies to it ([clinic-backbone.md, step 10](clinic-backbone.md#10-a-patients-copy)) |
| `page_key_sig` | with `page_key`: the app's signature of it for this sign-in and for its signed-in patient's key for the copies, made on its server with its signing key ([clinic-backbone.md, step 10](clinic-backbone.md#10-a-patients-copy)) |
| `prompt` | optional: `none` (no window, below), `login` or `consent` (the window, always), or `unlock` (the key for the patient's copies alone, [clinic-backbone.md, step 10](clinic-backbone.md#10-a-patients-copy)) |

The person signs in to Spine if they are not already, sees what the app asks for, and allows it or not. They come back to `redirect_uri` with `?code=…&state=…&iss=…`, or `?error=access_denied&state=…&iss=…`; a sign-in that asks `clinic` comes back with `#code=…&state=…&iss=…` in the fragment instead, for the person's page to redeem with a proof by its key and without the app's secret ([clinic-backbone.md, step 1](clinic-backbone.md#1-a-session)). Check `state` (it comes back exactly as sent) and `iss` (the server's address). The code is good once, for two minutes.

Then `POST /api/oauth/token` with a form: `grant_type=authorization_code`, `code`, `client_id`, `redirect_uri`, `code_verifier`, and `client_secret` for an app that has one. Once the request names a code, a client, an address and a verifier, a wrong value of any of them, or a wrong secret, spends the code. The answer:

```json
{ "access_token": "…", "token_type": "Bearer", "expires_in": 600, "scope": "openid email visits", "id_token": "…", "spine_sealed": "…", "spine_page_sealed": null }
```

`scope` is what the person allowed, which may be less than was asked. The ID token is a JWT signed with EdDSA (Ed25519); check it with the key at `/api/oauth/jwks`: `iss`, `aud` (the app's id), `exp`, and `nonce`. `sub` is the person's identifier for this app: the same each time, different for every other app. With `email`: `email` and `email_verified`. With `practice`, for a doctor whose practice is open: `spine_practice` with its `slug`, the doctor's `name` and their profile's address. With `clinic`: `spine_clinics`, the person's clinics of this app on the backbone, each `{ "id", "member", "role" }` (`owner`, `admin`, `doctor` or `desk`), and `[]` for someone in none: give the person access to the clinic's data in the app by it, and keep it current from the feed (`member_*`, below), since the token is read once, at sign-in. `GET /api/oauth/userinfo` with the access token (a JWT of type `at+jwt`, ten minutes) answers `sub` and the email. Neither token carries anything that names the person across apps.

`spine_sealed` is what the person's device sealed to the app, or null. It is base64url of `{"v":1,"from":"<the person's X25519 public key for this app>","box":"<nonce || box>"}`; open the box with `crypto_box_open_easy(<box>, <nonce>, <from>, <the app's box private key>)` (the nonce is its first `crypto_box_NONCEBYTES`, 24 bytes). `from` is the person's key for this app alone (another app is given another), the same from every device: keep it with `sub` the first time, and refuse a later one that names another key. Check that `client_id` inside is the app's and `nonce` the one sent, as in the ID token. Inside:

```json
{
  "v": 1,
  "at": "2026-12-10T09:00:00.000Z",
  "client_id": "<the app's id>",
  "nonce": "<the nonce sent>",
  "profile": { "name": "Sofia Exemplu", "born": "1990-01-01" },
  "health": { "medications": ["…"], "allergies": ["…"], "conditions": ["…"], "blood_type": "", "notes": "", "written_on": "2026-11-30" },
  "inbox": { "v": 1, "server": "https://spinevault.eu", "inbox": "<id>", "key": "<the inbox's X25519 public key>", "token": "<token>" },
  "copy_key": { "public_key": "<the patient's X25519 public key for the app's copies>", "version": 1, "proof": "<that the device holds it>", "page_key": "<the page_key sent, when one was>" }
}
```

Each part is there only if the person ticked it; `copy_key` is there at every approval, with `page_key` when the request carried one. Keep `inbox` with the patient's file: it is where visits go. `copy_key` is the key the clinic seals the patient's copies to; with it, `spine_page_sealed` carries the key's seed sealed to the page's key, which the app's server passes to its page unopened ([clinic-backbone.md, step 10](clinic-backbone.md#10-a-patients-copy)). It is null otherwise.

### Signing in again without the window

A patient who allowed the app before should not meet the permission window at every sign-in: each full approval makes a new inbox, and the one it replaces ends. There are three cases, and which one it is, is Spine's to say.

1. **The patient is signed in to Spine and the app asks only who they are.** Send them to `/connect-app` as in step 2 with `scope` made of `openid` and, if the app wants it, `email`, and `prompt=none`. Nothing is shown. They come back to `redirect_uri` with `?code=…&state=…&iss=…` and the code is exchanged as usual: the ID token carries the same `sub` as before, and `email` and `email_verified` when `email` was asked for and the patient allowed it (the grant is looked at again when the code is exchanged, so a patient who allowed the app again with less in the two minutes between gets the less). There is no `spine_sealed` (it is `null`), because nothing was sealed: the patient's inbox stays as it is, and what the app kept from the first approval (the inbox's address and token) stays good. The grant is not renewed and no new inbox is made.
2. **The patient is not signed in to Spine.** The app sends the same request without `prompt=none`, or with it and falls back to this when it gets `login_required`. The patient signs in to Spine and, when the same conditions hold (an open grant that covers the request, which asks only for `openid` and `email`, with no doctor to connect with and no `prompt` of `login` or `consent`), is taken straight back with a code. They see a short "Continuing to <the app's name>" screen with a "Cancel", which goes back to the app with `error=access_denied`, as declining does. No window is shown.
3. **Anything else gets the window:** a first approval, a request that asks for more than the patient allowed, anything the patient's device must seal (`profile`, `health`, `visits`, `links`, `practice`, `clinic`), a scope the patient has not allowed yet, a doctor to connect with (`spine_doctor`), an app that asked for it in so many words (`prompt=login` or `prompt=consent`), an app the patient ended under Account. The patient sees the window and allows it or not, as in step 2.

**What Spine remembers.** One grant for each person and app, holding the scopes the person ticked at their last approval. A request is covered when every scope it asks for is among them; a request with one more is not covered. Ending the app under Account ends the grant. An app that the support job declines, whether it was open or waiting for review, ends every grant of it, its codes and every inbox made for it. One whose name, contact, return addresses or keys are changed waits for review again, and counts up its version: once it is open again, a request from a patient whose approval is of an earlier version is not covered (`consent_required`), so every patient approves again in the window.

**What `prompt=none` answers.** Always a redirect to a `redirect_uri` the app registered, with `state` as sent and `iss`, and one of:

| Answer | Parameter | Meaning |
| --- | --- | --- |
| a code | `code=…` | The patient is signed in, allowed the app, and the request is covered and asks only for `openid` and `email`. |
| `login_required` | `error=login_required` | The patient is not signed in to Spine (or their sign-in is waiting for its second step, has run out, or is a person who has not agreed to the current texts), **or** is signed in and has no open grant for this app. **The two cases are not told apart, on purpose:** an app that was never allowed learns nothing of whether a visitor has a Spine session. Treat it as "show the normal window": send the request again without `prompt=none`. |
| `consent_required` | `error=consent_required` | The patient allowed the app, but the request asks for more than they allowed, or for anything the device must seal. Send the request again without `prompt=none`: the window is shown. |
| `invalid_request` | `error=invalid_request` | The request is wrong (`prompt` combined with other values, a missing or wrong `code_challenge`, an unknown scope, no `openid`). It does not depend on who is signed in. |

A request for an app Spine does not know, for one that is not open (waiting for review, declined or closed), or for an address the app did not register is **not gone back to**, with a session or without: the patient sees that the request is not complete. (Anyone can register an app, so a redirect from Spine to an address of an app that was never reviewed would be an open redirect.) `max_age` and `id_token_hint` are ignored. The discovery document says `prompt_values_supported: ["none", "unlock"]`: `unlock` is Spine's own, for the key to a patient's copies alone ([clinic-backbone.md, step 10](clinic-backbone.md#10-a-patients-copy)); a silent sign-in never carries that key.

**Limits.** One person's silent sign-ins are limited to thirty a minute: past that they are answered as nobody, `login_required`. From one address Spine answers `429` past sixty a minute; that answer reaches the patient's browser and not the app, which the page meets by showing the normal window, so a patient is never left at a dead end. Asking Spine whether someone is signed in does not keep their sign-in alive: a silent request only looks at the session.

**Keep using the stored inbox.** A silent sign-in does not bring the inbox again. The app keeps the inbox's address and token from the approval that made it and goes on sending visits with them; only a full approval replaces them. And **before a full approval ends the inbox, the patient's device takes in what waits in it** (the visits are taken in, a request for a link is asked again by the app), so a patient who approves again, or changes what they ticked, loses nothing the device could take in. If it could not take in everything, the patient is told so on the window, and what is still waiting is lost with the old inbox.

### 3. Is the inbox open?

`GET /api/inbox/<inbox>` with the inbox's token as `Authorization: Bearer <token>`. `200 { "state": "open", "public_key": "…" }`, or `404` when the patient disconnected the app, the token is wrong, or the app itself is not open on Spine (closed, or waiting for a person at Spine after a change to its name, contact, addresses or keys): the cases are not told apart. Ask before sending, and treat a 404 as "disconnected by the patient" only while the app is open; after a change to the app, wait until it is open again.

### 4. Sending a visit

Make the envelope, as a JSON string:

```json
{
  "v": 1,
  "clinic": { "name": "Clinica Albastră", "sign_key": "<Ed25519 public key>", "box_key": "<X25519 public key>" },
  "at": "2026-12-09T10:00:00.000Z",
  "kind": "visit",
  "visit": {
    "date": "2026-12-09",
    "title": "Control, tooth 36",
    "note": "Optional: one line for the patient.",
    "replaces": "<optional: the id of an earlier visit of this inbox that this one corrects>",
    "files": [ { "name": "plan.pdf", "type": "application/pdf", "data": "<the file's bytes>" } ]
  }
}
```

Then:

1. `sig` = `crypto_sign_detached(<the envelope string's UTF-8 bytes>, <the signing private key>)`.
2. `signed` = the JSON `{ "envelope": "<the envelope string, as signed>", "sig": "<sig>" }`. The envelope stays a string: what is verified is exactly the bytes that were signed.
3. `body` = `crypto_box_seal(<signed's UTF-8 bytes>, <the inbox's public key>)`.
4. `POST /api/inbox/<inbox>/deliveries` with the token and `{ "body": "<body>" }`.

**What the visit holds, three ways.** A file alone is read by the patient's device like any upload: its pages, and a model for what they say. A file with a `record` is read from the record: its values are kept as you send them, the file is kept as the original and no model reads it. A record alone (in `records`, with no file) is the same, and the patient's device writes it out as pages so the visit has an original to look at, share and print. The record is that file's whole content as far as Spine is concerned: attach a record only to a file your own software made from the same data. Send anything else (a report from elsewhere, a referral, a scan) without a record, and it is read in full. A visit may mix them:

```json
"visit": {
  "date": "2026-12-09",
  "title": "Control, tooth 36",
  "files": [
    { "name": "plan.pdf", "type": "application/pdf", "data": "<the file's bytes>", "record": {
      "doc_type": "consultation_note",
      "title": "Control, tooth 36",
      "date": "2026-12-09",
      "provider": "Clinica Albastră",
      "language": "ro",
      "summary": "Simple caries on 36, filled.",
      "doctors": [ { "name": "Ioana Exemplu", "specialty": "Stomatologie", "code": "X12345", "role": "author" } ],
      "fields": [ { "label": "Diagnosis", "value": "Simple caries 36" }, { "label": "Treatment", "value": "Composite filling 36" } ],
      "measurements": [ { "name": "Systolic pressure", "value": "120", "unit": "mmHg", "ref_low": "90", "ref_high": "140", "flag": "normal", "date": "2026-12-09" } ],
      "follow_ups": [ { "text": "Check-up in six months", "after_months": 6 } ],
      "tags": [ "dentist" ],
      "text": "The patient reports sensitivity to cold. A desensitising toothpaste is recommended."
    } }
  ],
  "records": [ { "title": "Periapical X-ray 36", "text": "No periapical lesions." } ]
}
```

Every key of a record is optional, and nothing else is taken: a record with a key not listed here, or a value not in its form, keeps the whole visit out, as any part not in the guide's form does, and the patient is told it was not taken in. `doc_type` is one of `lab_result`, `discharge_note`, `vaccination`, `imaging`, `prescription`, `consultation_note` (the default) or `other`. Dates are `YYYY-MM-DD`; a follow-up has `after_months` (1 to 120) or `on_date`; a doctor's `role` is `author` (the default), `prescriber`, `referrer` or `other`; a result's `flag` is `low`, `high` or `normal`; `language` is the two letters of the language the record is written in (send it: a record that names none is translated for a reader of any language, as a document whose language could not be told is). Every value is text, kept and shown as text, never as markup: a title, a name, a label or a result on one line (line breaks become spaces), a summary, a field's value and `text` on several. The limits: a title or a provider 200 characters, a label 100, a field's value 2,000, a summary 4,000, `text` 20,000; ten doctors, a hundred fields, three hundred results, twenty follow-ups and twenty tags. Where a record names no `title`, `date` or `provider`, the visit's title and date and your app's name as Spine knows it (the one reviewed, not the envelope's `clinic.name`) are used. Every file and record of a visit shows the patient "Sent by" with that name. A record is the document holding the file's first page: if the patient splits the file, a part split off is read from its own pages. A file the patient already holds is left as it is; send a corrected record with a new file.

`text` is the doctor's own words: the one part a model reads, on the patient's device, as it reads any document. What it finds (a summary, a diagnosis, a follow-up, a result) is added where the record says nothing; where the record gives a value, the record's stands. A record with no `text` costs no model call, and the visit has a summary only if you send one.

Files are PDFs or images (JPEG, PNG, HEIC); an image sent with no record is read by a model, so the person's device takes it in only where this Spine allows reading by a model, and otherwise skips it; files and records together at most twenty, and the sealed body at most eight megabytes; send a large visit in several deliveries. Answers: `200 { "ok": true, "id": …, "at": … }`, where `id` names the delivery in the feed (step 8) when the person's device takes it in; `400` for a body that is not one; `404` disconnected (or the app not open: step 3); `429 { "code": "full" }` when thirty deliveries (or eighty megabytes) wait for the patient's device, which takes them in when Spine is next open: try again later, and tell the staff the patient has not opened Spine (the first day of an inbox has larger limits: see "Sending a history" below). Sixty deliveries an hour to one inbox, and 120 looks a minute at one inbox or its replies: each is counted for the inbox once its token is checked, not for the address the app calls from, so a clinic sending every patient's visits from one server is limited for each patient, never for all of them together (the address has a limit too, against floods: 8,000 deliveries an hour, 2,400 looks a minute). The token is checked before the body is read, and calls with a wrong one are counted for the address: past sixty an hour, `429`. Past a limit the answer is `429 { "code": "rate_limited" }` (with `Retry-After`, seconds, where Spine knows it): wait, which is not the same as `full`.

**Sending again.** A delivery whose answer was lost (the connection dropped, a timeout) may have arrived or not. Send each delivery with an `Idempotency-Key` header, 1 to 128 characters of `A-Za-z0-9_-`, new for each delivery and the same when it is sent again: the second answers what the first did (the same `id`, with `Idempotent-Replayed: true`) and the patient gets it once. The key is the inbox's own, kept a day; a delivery whose instance stopped after it was kept and before the answer was written down is freed after ten minutes, and sent again after that it may arrive a second time; the same key with another body answers `409 { "code": "idempotency_mismatch" }`, and while the first is still being made `409 { "code": "idempotency_in_progress" }` (ask again in a moment). Only a delivery that was kept is remembered: a refused one (`400`, `429`) can be sent again with the same key. Without the header a delivery sent twice arrives twice (the patient's device sets the same file aside the second time, by its checksum, but a record with no file is taken in twice).

#### Sending a history

A patient who connects a cabinet's app late has history the cabinet should send: every visit it has on file. A new inbox has **a first day with larger limits** for exactly this. For 24 hours from the moment the patient allowed the app (an inbox is made then; allowing the app again makes a new inbox and a new day), the inbox takes up to 500 deliveries waiting at once and 400 MB of them (the patient's account, 800 MB across all its inboxes), and 2,000 deliveries an hour, instead of 30, 80 MB (120 MB) and 60. After the day the usual limits apply again, and what already waits stays until the patient's device takes it in. The operator can change these numbers (`SPINE_INBOX_HISTORY_*`, [configuration.md](configuration.md)), or turn the day off.

The window is the inbox's own age, which the patient's consent made: no request can ask for it, and an app cannot extend it.

**A history after the first day.** A cabinet the patient starts visiting later, or one whose staff were not online that first day, sends under the usual limits (60 an hour, 30 waiting, 80 MB): slow, but it works. The **patient** can open a new window of the same size: in Spine, under Account, at the app, **"Allow it to send my history now"**, which opens the larger limits for the same hours as a first day (`POST /api/app-grants/<id>/history`, the patient's own session; no request of an app can). It is not opened while one is open or within a day of one beginning, so at most one a day. Your app learns it from the feed (step 8): a `history_window` event carries `until`, when the window ends, and then the cabinet can send. Tell the patient where to press ("Open Spine, then Account, then Example Dental, then Allow it to send my history now"); the app cannot start it. A window the patient has not opened is not there: send under the usual limits and wait for `taken` events.

So send the history in the first day or in a window the patient opened, oldest first, and keep each delivery within eight megabytes. The patient's device takes deliveries in as Spine is open, and your app learns each one is taken from the feed (step 8): when the inbox is full (`429 full`), wait for `taken` events and send the next ones, rather than retry at once. Send each visit with an `Idempotency-Key` (the visit's own id in your records is a good one), so a history that is sent twice (a retry, a restart) stores each visit once.

Large scans do not belong in this: a deliveries' bytes wait in Spine's database, which is why the window's byte limit is modest, and why what waits in all of Spine's inboxes together is bounded (`SPINE_INBOX_WAITING_TOTAL_MB`, 2048 MB) and so is what waits for one app across its patients (`SPINE_INBOX_APP_WAITING_MB`, 1024 MB): past them `429 full`, whoever the delivery is for. Send a large file as a study (a large file in a visit, below) instead. The patient's device is given what waits in replies of about twenty megabytes at most, each taken in before it asks again.

#### A visit signed with a cabinet's own key

When the app's server must never read a visit (the clinic's staff write it in their browsers, and only their devices hold the cabinet's keys), the visit is not signed with the app's key, which the server holds, but with a key of the cabinet's. The patient's device still trusts only the app it connected, so the app vouches for the cabinet's key with a short certificate.

1. **The cabinet's key.** A staff device makes an Ed25519 key pair for the cabinet (`crypto_sign_keypair`). The private half is kept sealed on the [backbone](clinic-backbone.md) like the cabinet's other secrets: the app's server never holds it.
2. **The certificate.** The app's server makes this JSON string and signs it, as sent, with the app's registered signing key: `{"v":1,"app":"<your client_id>","cabinet":"<the cabinet's id: 1 to 64 of A-Za-z0-9_->","name":"<the cabinet's name>","key":"<the cabinet's public signing key, base64url>","not_before":"<ISO 8601>","not_after":"<ISO 8601>"}`. It may be good for ninety days at most; seven to thirty is wise, since it cannot be called back (below). `cert_sig` = `crypto_sign_detached(<the string's UTF-8 bytes>, <the app's signing private key>)`. The string stays a string: what is verified is exactly the bytes that were signed. The server sees a key and a name, never a visit.
3. **The visit.** The staff browser makes the envelope as above, with `clinic` the app's own (its name, its registered signing key, which the patient's inbox pinned, and its box key) and `via`: `{ "cert": "<the certificate string>", "sig": "<cert_sig>" }`. It signs the envelope string with the **cabinet's** private key, and seals to the inbox key. Nothing else changes: `signed` and `body` are made as in the three numbered steps under "Sending a visit" above, with the cabinet's key in place of the app's.
4. **The app's server** receives the sealed `body` from the browser, adds the inbox token, and POSTs it to `/api/inbox/<inbox>/deliveries`, as for any visit. It cannot open it.

A full example, with invented values (keys shortened):

```json
{
  "v": 1,
  "clinic": { "name": "Example Dental", "sign_key": "<the app's Ed25519 public key>", "box_key": "<the app's X25519 public key>" },
  "at": "2026-12-09T10:00:00.000Z",
  "via": {
    "cert": "{\"v\":1,\"app\":\"app-9f3c1a\",\"cabinet\":\"cab-ana-7\",\"name\":\"Cabinet Dr. Exemplu\",\"key\":\"<the cabinet's Ed25519 public key>\",\"not_before\":\"2026-12-01T00:00:00.000Z\",\"not_after\":\"2027-01-15T00:00:00.000Z\"}",
    "sig": "<64 bytes, base64url: the app's signature over the string above>"
  },
  "kind": "visit",
  "visit": { "date": "2026-12-09", "title": "Control, tooth 36", "files": [], "records": [ { "doc_type": "consultation_note", "title": "Control, tooth 36" } ] }
}
```

What the patient's device checks, in this order, and refuses the visit (with the notice it gives for any other visit that is not signed by the clinic they connected) when any fails:

- the inbox is pinned to its app (it is, for an app that was registered when the patient allowed it), and `clinic.sign_key` is the pinned key;
- the certificate is in the form above (an id of 1 to 64 characters, a name of 1 to 100, a 32-byte key, a life of at most ninety days) and the app's pinned key signed its exact string;
- `app` is this inbox's app, so another app's certificate for a cabinet of the same id vouches for nothing;
- both the time the envelope says it was signed (`at`) and the time the visit reached Spine (which Spine's own clock wrote, so neither the clinic's nor the patient's clock decides it) lie within `not_before` and `not_after`, give or take ten minutes: a visit that waited weeks for the patient's device is still good after the certificate has ended;
- the envelope's signature checks with the cabinet's key in the certificate.

The patient sees the sender as "<cabinet name> via <app>": the cabinet's name is the app's word, as the app's own details are (a person at Spine looked at the app, not at its cabinets), and the app's name beside it is the one reviewed. The cabinet's name also stands for the clinic of a record that names none.

**Replacing or withdrawing a cabinet's key.** A certificate cannot be recalled: it ends at `not_after`, and **short-lived certificates are the intended answer**: make each for fourteen days (ninety is the most Spine takes) and issue the next before it ends, so a key that is replaced, or a person who leaves the cabinet, stops being good within the fortnight and the app need only stop issuing. To replace a key, make a new pair and a new certificate, and stop using the old key. **A stolen cabinet key cannot deliver anything by itself**: a delivery also needs the inbox's token, which only the app's server holds, so whoever has the key but not the token has nothing to send it with. The risk is the key together with the app's server, and the app controls both. **In an emergency** (a cabinet's device lost, a member gone in a hurry) the app stops forwarding that cabinet's visits and does not renew its certificate; a patient can end what they allowed at any time (Account), which ends the inbox. A visit signed by the app itself, as before, is still taken.

### Correcting a visit

A note fixed or a plan changed after the visit was sent is a new visit that names the one it corrects: `visit.replaces` is the `id` Spine answered when the earlier visit was sent (step 4's `200 { "ok": true, "id": … }`). The patient's device then keeps the new visit in their lists and the documents of the earlier one as **Earlier versions of this visit** on its page, each openable, and an earlier document's page says it was replaced by a later version of this visit and links to its first shown document. A visit is one version, however many files it has. Nothing is deleted, and what the patient did to the earlier one (tags, reviewed) stays with it.

- **Only your own earlier visits, by inbox.** The id must be one of this inbox's, and an inbox is one app's for one patient: **not one cabinet's**, so a visit sent for any cabinet of your app can correct an earlier visit of any other cabinet of it to that patient, and your app decides which may. An id of another inbox, one the device does not hold, one of the patient's own uploads, or one not in the form names nothing, and the visit is then taken in as a new one: an app can retire its own earlier visits and nothing else.
- **A correction must differ.** A file the patient already holds is left as it is (step 4), and a visit none of whose files was taken in replaces nothing. A correction that changes the record changes the pages it is written out as, so it differs; a corrected PDF differs in its bytes. **A correction none of whose files was kept is told to you as `taken` with `skipped` equal to the number of its files** (step 8): it did not land. Send it changed.
- **A chain works.** Name the latest version or any earlier one of the visit: the latest is the one replaced, so a correction made from a stale copy does not leave two versions standing.
- **When.** The earlier visit leaves the lists while the corrected one has a document that is shown: once a file of it is taken in **and readable**. Until then (a PDF still being read, one the model could not read, one the patient set aside) the patient sees the earlier one, and if the corrected visit is deleted the earlier one is back. The feed says when it arrived (step 8, `taken`, or `taken` with `skipped`, or `refused`).
- **Links made earlier.** A link the patient made for chosen documents that holds the replaced one no longer shows it, and does not show the documents of the corrected visit instead: a choice of documents is the patient's, and the corrected visit may hold documents they never chose. A link for everything, a tag or a period shows the latest version. The earlier document's page says so ("A link made before it was replaced no longer shows it; a link made now holds the latest version"), and a confirmed episode that held it lists only documents that are shown, so it no longer lists the replaced one and does not gain the correction.
- **Not for a large file.** A study (below) is not replaced: send the new file as a new study.

### A large file in a visit

A scan (a CBCT, a DICOM study) or any file too large for a delivery (eight megabytes) goes as a **study**: Spine keeps its sealed bytes, which only the patient's device can open, until the device takes it in or the person declines it. Spine sees its size and nothing else. It is kept as it came: nothing reads it, no model sees it, and it is never part of a share.

1. **Start it.** `POST /api/inbox/<inbox>/studies` with the inbox's token and `{ "size": <the sealed size> }`. The answer is `{ "study": { "id", "size", "received": 0, "state": "sending", "expires_at", "url", "headers", "piece_multiple": 262144 } }`. A study may be as large sealed as `SPINE_INBOX_STUDY_MB` on that Spine (2056 MB unless its operator set another: 2 GiB of content and the sealing's few megabytes), the one limit on a single study's size, since the patient's device sets none of its own (it still counts against the patient's storage once taken in); five may wait in one inbox, and 8 GiB in all of a patient's inboxes: past those `413 too_big` or `429 full`. Sent with an `Idempotency-Key` and again, it answers the same study with a new token (the old one stops working), so a lost answer costs nothing. A study past its time that the hourly sweep has not removed yet counts for nothing, and the app's studies are bounded in all (`SPINE_INBOX_STUDY_APP_MB`, 20 GiB), whatever the number of its patients.
2. **Seal it** in independent chunks, as the backbone's guide says for any large file ([clinic-backbone.md](clinic-backbone.md), "Sealing a large record": the `SPS2` marker, a 16-byte prefix, the header, the chunks of 4 MiB with the nonce of their index), with two differences. The key is made from the study's own key, 32 random bytes made for this study: `crypto_kdf_derive_from_key(32, 1, "SPINEbig", <the study key>)`. And the header, 1,024 bytes of JSON padded with spaces, names the inbox and the study, not a clinic's file: `{ "v": 2, "inbox": "<the inbox's id>", "study": "<the study's id>", "name": "…", "type": "…", "chunk": 4194304, "chunks": <how many>, "size": <the content's bytes> }`. The sealed size is 4 + 16 + 1,040 + the content's bytes + 16 for each chunk.
3. **Send the pieces** to `url` with `headers` and `Content-Range`, as for a large record: each piece but the last a multiple of `piece_multiple`, at most 128 MiB on a disk; `308` with the `Range` held until the last, which answers `200`; `bytes */<size>` with no body, or `GET /api/inbox/<inbox>/studies/<study>` (`received`), says how far it got, so a page that was reloaded goes on from there. On a Spine with a bucket, `url` is the bucket's own upload session and `headers` is empty. On a disk, the study's token is in `X-Upload-Token`, never in the address, and the pieces answer any origin: the **staff's browser can send them straight to Spine**, so the app's server, which holds the inbox's token and starts the study, never holds the bytes. Make the study's key and seal the chunks in that browser.
4. **Finish it.** `POST /api/inbox/<inbox>/studies/<study>/finish`: Spine checks it holds exactly the size declared (`409 size` ends a study that holds another; `409 incomplete` says how far it got), puts the bytes in their place and then marks the study ready, so a finish cut off part way is repaired by sending it again, and two at once both answer the same success. It keeps the study thirty days for the patient's device (`SPINE_INBOX_STUDY_DAYS`). `DELETE /api/inbox/<inbox>/studies/<study>` gives one up.
5. **Name it in a visit.** The visit's `studies` is a list of at most five: `{ "id": "<the study's id>", "inbox": "<the inbox's id: a visit names only studies sent to the inbox it comes to>", "name": "cbct-36.zip", "type": "application/zip", "size": <the content's bytes>, "chunks": <how many>, "key": "<the study key, base64url>", "hash": "<BLAKE2b-256 of the whole sealed object, base64url: crypto_generichash(32, …)>" }`. The envelope is sealed to the inbox, so the key reaches only the patient's device. A visit may have only studies (`"files": []`).

A full example, with invented values: a 40 MB scan (41,943,040 bytes) is 10 chunks of 4 MiB, so the sealed study is 4 + 16 + 1,040 + 41,943,040 + 160 = 41,944,260 bytes. The app asks for `{ "size": 41944260 }`, sends 8 MiB pieces (`bytes 0-8388607/41944260`, … five of them, each answered `308`), and the sixth, `bytes 41943040-41944259/41944260` (1,220 bytes), answers `200`; it finishes the study and sends a visit whose `studies` names it with `"size": 41943040, "chunks": 10`. Chunk 3 of the sealed object starts at byte 1,060 + 3 × 4,194,320 = 12,584,020.

**What the patient's device does.** It records the offer (the study's id, its key, its hash and chunks, sealed in the patient's vault with their records) and takes the visit out of the inbox at once, so the key is not left on a server. The person sees the file on their Upload page: its name, its size, who sent it (as for any visit) and what it will use of their storage, which counts like any file they keep; they take it in or decline it. Taking it in reads the sealed study from Spine a chunk at a time (`Range`), opens each chunk, and saves the content to the vault in pieces of 16 MiB, so the page never holds more than a piece and a chunk or two, and a page reloaded goes on from the pieces already saved. It refuses the study, and keeps none of it, when the header does not name this inbox and this study, a chunk does not open in its place, a size is not what the visit said, or (when it is read in one go) the whole is not what the hash says. Then it tells Spine to remove the sealed study. A study declined, or not taken in thirty days, is removed; so is one whose inbox ends however it ends (the patient ends the inbox or what they allowed, allows the app again, which replaces it, a consent that did not finish, the support job closes the app), with any piece of it still staged, and all of a patient's when the account is deleted. An app learns from `GET …/studies/<study>` that one is gone (`404`), not whether it was taken or declined.

The person downloads a kept file from the same page. Where their browser can write a file as a stream (Chrome and Edge, through the save dialog) it is written piece by piece, whatever its size; elsewhere a file of up to 256 MiB is gathered into one download, and a larger one says that a computer's Chrome or Edge is needed. A scan sent in [scan-kit](https://github.com/OMN-Edge/scan-kit)'s packed form (type `application/vnd.scan-kit.dicom-series`: the slices in the order they were taken, behind an index of where each lies) can also be looked at there, as it was saved: one image at a time, moved through with a slider, two buttons or the arrow keys, each read from the pieces that hold it, so a scan of any size opens without being read whole. Slices stored uncompressed or compressed in the forms scan-kit 0.3 decodes (deflated, JPEG Lossless, JPEG 2000, JPEG-LS, RLE Lossless, 8-bit JPEG baseline) are drawn, each decoder loaded on the device the first time a slice in its form is shown; one in another form is not drawn. The viewer shows and does nothing else (no ruler, no brightness or contrast, no other plane, no mark), and says it is not a tool for diagnosis. A scan in any other form (a ZIP of a CD's files, a single DICOM file) is kept and downloaded as any other file. `check:clinic-app` sends a 40 MB scan in that form as a study, takes it in, downloads it and compares it byte for byte, and looks at it in Chrome; `kept-files.test.ts`, `study-take.test.ts` and `kept-scan.test.ts` cover the pieces. These files are not part of an export of the archive.

**The browser's `Origin`, where Spine keeps its files in a bucket (the public service).** The pieces go from the staff's browser straight to Google, which answers a browser only if the upload session was made with that browser's `Origin`. Spine reads the `Origin` header of the request that starts the study (scheme, host and port, no path: `https://app.example` or `http://localhost:5173`; anything else is ignored) and gives it to Google when it makes the session. An app **whose server holds the inbox's token starts the study** (the token must stay on the server), and a server's request has no `Origin`: it must send one, `Origin: https://<the page the staff's browsers run>`, on the start request, one origin for each study. Without it the study is made and the pieces are sent, but a browser cannot read Google's answers and its uploads fail. A backbone large record is started by the browser itself, with its session, and so sends its own `Origin`. On a Spine with a disk (a Pi, a test copy) there is nothing to set: the pieces go to Spine, which answers any origin. The bucket path is checked by `large-records.test.ts` ("a bucket's resumable session": the session started for one object and one size with the browser's `Origin`), `inbox-studies.test.ts` and `objects.test.ts`, against a stand-in that answers as Google's documentation describes; `check:clinic-app` runs on a disk.

### 5. A link for an appointment, when it is booked

With `links` allowed, when the person books, send them to `https://<server>/app-link` with `client_id`, `redirect_uri` (registered, exactly), `state`, `clinic` (the id of the app's [backbone clinic](clinic-backbone.md) the appointment is at, required), `starts_at` and `ends_at`, both required (the appointment, ISO 8601 with its zone, `Z` or an offset, URL-encoded, starting within thirty days, at most twelve hours long), and an optional `note` (a line, 200 characters at most). Spine shows them the appointment, the clinic's name as Spine has it, and when the clinic will be able to open the link; they give it or not. They come back to `redirect_uri` with the answer after the `#`, so it is in no server's log: `#spine_link=<reply>&state=…`, or `#error=access_denied&state=…`. Before asking anything, Spine shows the person that the request cannot be answered, and their Back button returns `#error=invalid_request&state=…` for a `clinic` that is not one of this app's, and `#error=clinic_unavailable&state=…` for one whose drop box takes nothing now (not set up, or waiting for a new version after a reviewer left: [step 9 of the backbone](clinic-backbone.md#9-deposits-from-patients)). The person's device also sends them back with `#error=clinic_unavailable&state=…`, once they press to give the link and before any link is made, when the drop box's key carries no certificate of the app's that checks with the app's signing key the device pinned (below).

The reply is a nonce (`crypto_box_NONCEBYTES`, 24 bytes) followed by a box; open it with `crypto_box_open_easy(<box>, <nonce>, <the inbox's public key>, <the app's box private key>)`. It opens only if the person's device made it, with the inbox made for the app, and holds:

```json
{ "v": 2, "kind": "link", "clinic": "<the clinic's id>", "dropbox_version": 1, "sealed_address": "<base64url>", "until": "2026-12-17T13:00:00.000Z", "opens": "2026-12-17T08:00:00.000Z", "appointment": "2026-12-17T10:00:00.000Z" }
```

**The app's server keeps the link's address only sealed.** `sealed_address` is `crypto_box_seal(<the address>, <the drop box's public key of dropbox_version>)`, sealed by the person's device only after it checked the app's certificate of that key (the backbone guide, step 9, "The drop box's keys") with the app's signing key it pinned when the person allowed the app, so a key Spine handed out that the app did not sign gets nothing: keep it with the appointment, and pass it to the clinic's people in the app. A reviewer's device opens it with `crypto_box_seal_open(<sealed_address>, <the drop box's public key>, <its private key of that version>)`, the key it opens a deposit's header with, and gets `https://<server>/share/<id>#<key>`; check that it starts with your Spine's `/share/`, and open it in a browser from `opens` on. So the people at the clinic who may review what patients send (the owner always, admins and doctors by default, the front desk if the clinic adds it) are the ones who can open a patient's link, and a link already given cannot be read from the app's database, logs or backups. The app's server holds no session of the clinic's people (they sign in from their own page, bound to a key it made: the backbone guide, step 1), so it cannot change the drop box's key on its own; an app that served altered page code could, while a manager has it open, and Spine then mails the owner and every reviewer and shows it under their Account, naming who made it. The link holds everything in those records and follows them while the person's Spine is open. Before `opens` it shows a page that says when it opens and nothing else; it ends at `until`. The person sees each time it is opened, from which country, and what was read.

**Drop boxes set up before the app certified its keys.** Spine keeps no drop-box key without the app's certificate since the certificates came, and a person's device gives no link to a key without one. A clinic whose drop box was set up before shows `needs_certificate: true` at `GET /api/backbone/clinics/<id>/dropbox`, and its patients' links (here and in step 6) come back `clinic_unavailable` until it has a new version. What an app does:

1. **Its server makes the certificate.** For an owner or admin of the clinic (their checked ID token's `spine_clinics`), sign `"spine-dropbox-key:v1\n" + <client_id> + "\n" + <the clinic's id> + "\n" + <the version> + "\n" + <the public key>` with the app's signing key (`spineApp().dropboxCertificate` in spine-client 0.7.0) and give it to their page.
2. **The page sends it with the key** at `POST /api/backbone/clinics/<id>/dropbox` (`setDropbox` in spine-client), at every new version from now on.
3. **Once, after the update,** when an owner or admin of a clinic that shows `needs_certificate` opens the app, have their page make the next version, as after a reviewer leaves.
4. **The page that seals a patient's deposit** checks the certificate with the app's own signing key before it seals the header (`depositPlace` and `sealDepositHeader`), and keeps the `secret` a deposit's start answers, sending it as `X-Deposit-Secret` with every later call about that deposit.

### 6. Asking for a link through the inbox

An app can also ask through the inbox, for a person who is at the desk with Spine open: the same envelope as a visit, with `"kind": "link_request"` and, in place of `visit`, `"request": { "hours": 2, "note": "For today's visit at 14:00.", "clinic": "<the clinic's id>" }` (`hours` from 1 to 720; `clinic` as in step 5, which the person's device needs to give a link, as it needs the person to have allowed `links`: without it, with a clinic whose drop box takes nothing now, or with one whose key carries no certificate of the app's that checks with the key the inbox pinned, the person can only answer no). Sign, seal and send it as a visit. Then `GET /api/inbox/<inbox>/replies` with the inbox's token: `200 { "replies": [ { "body": "…", "at": "…" } ] }`. Each reply is given once and then removed; ask every few seconds while waiting, and stop after a few minutes. A reply opens as in step 5 and holds `{ "v": 2, "kind": "link", "clinic": "…", "dropbox_version": 1, "sealed_address": "…", "until": "…" }`, its address opened by the clinic's reviewers as in step 5, or `{ "v": 1, "kind": "declined" }`.

### 7. When the person ends it

The person ends what they allowed in Spine, under Account, or disconnects the app's inbox in the chat panel. Spine's support job can also close an app that misbehaves, which does the same for everyone who allowed it. A sign-in with that person then fails, every inbox route answers `404`, and whatever was waiting is removed; the app shows the person's file as disconnected. An app learns that a person ended it from its feed (step 8), or from the next `404`; an app the support job closed is told nothing in its feed, which then refuses it (`401 invalid_client`), and every inbox route answers it `404`. There is nothing for the app to call to end it itself: it forgets the inbox.

### 8. What happened

Spine never calls an app: it fetches no address an app or anyone else supplies. An app asks instead, every few minutes: `GET /api/apps/events?after=<next>` answers what happened that it cannot learn otherwise, oldest first, a hundred at a time, of the last thirty days:

```json
{ "events": [
    { "id": "…", "kind": "taken", "sub": "<the person's sub>", "inbox": "<inbox id>", "delivery": "<the id step 4 gave>", "at": "2026-12-11T10:00:02.000Z" },
    { "id": "…", "kind": "refused", "sub": "…", "inbox": "…", "delivery": "<the id step 4 gave>", "reason": "signature", "at": "…" },
    { "id": "…", "kind": "study_taken", "sub": "…", "inbox": "…", "study": "<the study's id>", "delivery": "<the visit that named it>", "at": "…" },
    { "id": "…", "kind": "history_window", "sub": "…", "inbox": "…", "until": "2026-12-13T10:00:00.000Z", "at": "…" },
    { "id": "…", "kind": "ended", "sub": "…", "inbox": "…", "at": "…" }
  ], "next": "…", "more": false }
```

What the patient's device did with what the app sent, told by the device:

- `taken`: the person's device took in a delivery (a visit, or a request for a link): everything in it was kept, or was already in their records. **It means the patient has it.** With `skipped: n` the visit was taken in part: `n` of its files were not (one the device could not use, or past the twenty a visit holds); send those again if they matter. An event without `skipped` is a visit taken whole.
- `refused`: the device did not take the delivery in and removed it. `reason` is coarse: `form` (not a delivery in the form of step 4, or a record that is not in the form), `signature` (not signed by the key the patient pinned for the app), `certificate` (a visit signed with a cabinet's key whose certificate does not hold: ended, not yet valid, another app's, or a key it does not name) or `other` (a visit none of whose files could be taken in). The patient is told too; the app is told so that it does not believe the patient has the visit. Fix the cause and send it again: a refused delivery is not kept.
- `study_taken`, `study_declined`, `study_expired`: what became of a large file (a study, below): the person took it in, declined it (or the device did not keep it because it was not what the visit said), or its time passed (a day for one not finished, thirty days for one not taken in). `study` is the id step 4's "A large file in a visit" gave; `delivery` is the visit that named it, when the patient's device knew it (match on `study` when it is not there). After `study_expired` the sealed bytes are gone from Spine: send the file again as a new study. **`study_expired` can arrive for a study the patient did take in**, if the device could not tell Spine so before the thirty days ran out (it tells it again at every look, so only a device left shut that long): match on your own record of the study before you send it again.
- `history_window`: the patient opened a window for sending their history ("A history after the first day", step 4): `until` is when it ends. Send the history now, within it.
- `inbox_ended`: the person disconnected the inbox; they can still sign in to the app.
- `ended`: the person ended all they allowed, or deleted their account. Sign-ins with them fail and the inbox is gone.

Who works at the app's clinics on the backbone, told by Spine as it changes ([clinic-backbone.md](clinic-backbone.md), "People"), each `{ "id", "kind", "sub", "clinic", "member", "role", "at" }` with `sub` the person's identifier for this app:

- `member_added`: they joined the clinic, by an invitation or by setting it up (`role` `owner`).
- `member_role`: their role changed (by the owner or an admin, or to `owner` when the clinic passed to them because its owner's account was deleted): give and take the app's own data's access by the new role now, without waiting for them to sign in again.
- `member_removed`: they left it, with `reason` `removed` (by the owner or an admin) or `account_deleted`; `role` is the one they had. Take their access to the clinic's data away.

The whole list of one clinic, to check what the app keeps against Spine's (after its server was down longer than the feed keeps, or when it starts): `GET /api/backbone/apps/clinics/<clinic>/members`, with an assertion signed with the app's key for that address, as for the feed. It answers `{ "members": [{ "member", "sub", "role", "since" }] }` for one of the app's clinics, `404` for any other, and names nobody outside the clinic.

An event holds no content: a reason is one of the words above, and what it says is the patient's device's word. A device from before these existed tells only that it removed a delivery, which is told as `taken`.

`sub` is the person's identifier in the app's ID tokens. Keep `next` and send it the next time; with `more`, ask again at once. An event appears two seconds after it happens.

The app proves itself with an assertion it makes for each call, the `Authorization: Bearer` of the request: a JWT with the header `{ "alg": "EdDSA", "typ": "JWT" }` and the claims `iss` and `sub` its `client_id`, `aud` `https://<server>/api/apps/events`, `exp` at most five minutes ahead, and a `jti` of 16 to 128 characters from `A-Za-z0-9_-`, new each time; signed with its signing key (`crypto_sign_detached` over `<header>.<claims>`, base64url). No secret travels, so an app in a page or on a phone calls it as a server does. Each assertion is good once; a wrong one, or one used before, answers `401 invalid_client`.

The person sees the same history under Account, with each app they allowed: when it signed them in, sent them something and when they allowed, stopped or ended it; never what was sent.

## For developers

Everything an app calls is described for machines at `https://<server>/api/openapi.json` (OpenAPI 3.1): each route with its parameters, its body, its answers and errors, and a link to the section of this page or [clinic-backbone.md](clinic-backbone.md) that explains it. The two guides are on Spine's own site at `/developers`, and as Markdown at `/api/developer-guides/integrations` and `/api/developer-guides/clinic-backbone`. Nothing of these needs a key: they describe the routes, and are the same for everyone.

An app written in JavaScript or TypeScript can use [spine-client](https://github.com/OMN-Edge/spine-client) (MIT, for Node and the browser, with the app's own libsodium): the steps of this guide and of [clinic-backbone.md](clinic-backbone.md) on the app's side, from signing a person in to sealed records and large files. It is one way to follow these guides, not a second contract: the guides are what Spine holds to. Spine's CI runs the release it pins against Spine itself (`server/src/__tests__/spine-client.test.ts`), so a change to Spine that would break an app on that release fails there.

A coding assistant can read the same through Spine's documentation MCP server, at `https://<server>/api/mcp` (Streamable HTTP, answers as JSON). Its tools: `list_routes`, `get_route` (a route in full, with its guide section), `read_guide` and `search_docs`; the guides and the description are also its resources. It calls no route and reads no account: it is documentation. For Claude Code: `claude mcp add --transport http spine-docs https://<server>/api/mcp`.

## What an app uses

Spine counts what each app does, month by month, for billing apps later: sign-ins (tokens given), the different people who signed in, deliveries to inboxes and their bytes, records written to and read from the clinic backbone with their bytes (a patient's copy and a deposit among them); and what the app holds now: the people who allowed it and have not ended it, its clinics, and the bytes they keep, and its clinics' patients, counted by their care files (every patient of a clinic has one, [clinic-backbone.md](clinic-backbone.md#4-care-files-and-who-opens-them)): all on file, and those treated this month, with anything written to their care file since the month began (a record, a state, a version of their copy, a deposit filed into it). A patient counts however they sign in to the app, or if they never do. Deliveries count what reached the app's inboxes, and a person connected to the app can send to their own inbox too (the token comes from their device), so a bill should rest on sign-ins, people and the backbone, not on deliveries. Counts never name a person: someone who signed in counts once a month, by the random id of what they allowed the app, kept only for that month. Whoever registered the app sees them at `/clinic-apps`, and Spine's support job beside the app; there is no charge for any of it yet.

## Testing an app

Build against a Spine of your own first, a test copy: nothing on it is real, so a test can be careless, and it needs no AI service, since an app calls none. The copy is a separate Spine: its accounts, apps and keys do not exist on any other, and an app is registered again on the real service when it is ready, where it waits for a person at Spine as every app does.

1. **Start it.** With Docker ([self-host.md](self-host.md)): `SPINE_DOMAIN=localhost ./install.sh -e` (press Enter when it asks for an Anthropic API key: none is needed), add `SPINE_MAILER=outbox` to `.env`, then `docker compose up -d`. Spine is at `https://localhost`, with a certificate the browser warns about once. From a clone instead, [developing.md](developing.md) says how to run it.
2. **Make the test people.** `docker compose exec web node dist/cli.js sandbox-people` makes five invented accounts and prints each one's password once: `dev@example.test` (whoever builds the app), two patients (`ana@example.test`, `mihai@example.test`), a dentist whose practice is open (`dentist@example.test`, for the `practice` scope and `spine_doctor`), and someone at the clinic's front desk (`desk@example.test`, for the [clinic backbone](clinic-backbone.md)). Each chooses its own password at its first sign-in, and its vault is made then, in the browser. Run again, it leaves the ones already there as they are.
3. **Register the app** as `dev@example.test` at `/clinic-apps`, with a return address such as `http://localhost:4000/after-spine`, and keep the key file it saves (step 1 of the protocol).
4. **Open it** with `docker compose exec web node dist/cli.js open-app <client_id>`, which does what a person at Spine does on the real service. A change to the app's name, contact or addresses, or new keys, make it wait again: open it again the same way. If the account that registered it is deleted, `give-app <client_id> <email>` gives it to another, as the support job would.
5. **Sign a patient in** to the app from another browser profile or a private window, then follow steps 2 to 7 of the protocol.
6. **Read the mail.** With `SPINE_MAILER=outbox` nothing is sent: each message is a line of JSON in `outbox.jsonl` in the data directory (`docker compose exec web tail -f /data/outbox.jsonl`), with its codes and links: a code for the second step at sign-in, a link to reset a password, the message that an app's keys were replaced.

The outbox and `sandbox-people` work only on a test copy: Spine refuses to start with `SPINE_MAILER=outbox`, and the command refuses to run, unless `SPINE_DOMAIN` is unset or is `localhost`, `127.0.0.1`, `[::1]` or a name under `.localhost` or `.test`; the command also refuses a database that holds any account not under `.test` or `.localhost`, so it cannot reach a real one from a test copy's shell. The copy answers on ports 80 and 443 of every network the machine is on: on a shared network, anyone there can reach it, which matters little while everything on it is invented.

`server/src/__tests__/apps.test.ts` plays the app's side of signing in, `web/src/crypto/inbox.test.ts` of opening what was sealed, sending a visit and opening a reply, and `web/browser-check/clinic-app.mjs` runs the steps above in a browser and plays the app's server in JavaScript with libsodium: they are the reference when a byte does not match.

## What Spine keeps

For the app: its name, contact, return addresses, public keys, the hash of its secret, a version counted up at each change a person approves, when its keys were last replaced, a copy of its key file sealed under the builder's account key if they chose to keep one (Spine cannot open it), the review, what it used each month (counts and bytes), and what happened (step 8): the kind, the time and the person's `sub` for that app, kept a year. For each person who allowed it: what they allowed and when, the app version they approved, the app's signing and box keys as their device pinned them (sealed under their account key), the version of the key for the app's copies of their chart, whose records its visits go to, the inbox made for it, and a sign-in's code (by its hash, with that key's seed sealed to the app's page) for its two minutes. For the inbox: the hash of its token, the sealed deliveries until the person's device takes them in, the sealed replies until the app takes them, the sealed bytes of each large file (a study) while it is sent and until the patient takes it in or declines it (then they go; the patient's copy is in their own vault, sealed, and counts against their storage) with the study's size and time and never its name or content, and when the inbox was made, last written to and ended, and when a window the patient opened for a history ends. The events of step 8 keep a coarse reason or a count, never content; a delivery's key in a request that must not be repeated (`Idempotency-Key`) is kept a day with the answer. It opens none of what was sealed. Deleting the person's account removes all of theirs, except an `ended` event for each app they allowed and a `member_removed` event for each clinic of an app they worked at, kept thirty days without the account so the app learns of it; deleting the account that registered the app removes that account and the key file sealed under its key, and the app stays, waiting for the support job to give it to another account (step 1, "When its developer's account is deleted").
