# Apps that work with Spine

How a clinic's own software (a dental practice's records, a clinic's front desk) works with Spine: what it may do, how it should look and read to the people who use it, and the exact protocol. It is written for whoever builds such software, and is the whole of what they need; nothing here depends on Spine's code. What Spine itself does with it is in [doctors.md](doctors.md), and the security entry is SECURITY.md **M-60**.

## What an app can do

1. **Be connected by a patient, at the desk.** The patient opens Spine on their phone, chooses "Connect a clinic's software" in the chat panel, names the clinic and shows a code. The app scans it. From then on the app can write to that patient's Spine, and to nothing else.
2. **Send each visit's documents.** After a visit, the app sends the documents (a PDF of the visit, a treatment plan, X-rays as images), sealed so that only the patient's devices open them. The patient's device takes them in the next time Spine is open, into the records of the person who was open when the code was shown, and reads them as it reads any upload.
3. **Ask for a link for the visit.** At check-in, the app asks for a link of the patient's records for a few hours. The patient answers on their phone; if they say yes, the app gets the link's address, sealed to the app's own key, and opens it in a browser as any reader of a link does.

An app **cannot** read anything in a patient's Spine except a link the patient gives it, cannot find a patient, and cannot connect without the patient showing the code. A patient disconnects the app at any time, and from then on everything the app sends is refused.

## How the app should look and read

The patient meets Spine's name in the app, and the doctor uses the app all day. These rules keep both of them clear about what happens where.

- **Say what goes where, in the person's words.** "Send to the patient's Spine", not "sync" or "export". After sending: "Sent to Sofia's Spine. It appears there the next time she opens it."
- **The patient connects, never the clinic.** The connect step is a camera view titled "Scan the code the patient shows in Spine", with one line under it: "The patient chooses this in Spine, under Clinic software." Never offer to look a patient up in Spine, invite a patient by e-mail to "join", or pre-fill anything from Spine.
- **Show the connection on the patient's file**, as a state: "Spine: connected on 9 December", and "Spine: disconnected by the patient" when a send is refused with 404. A disconnected file offers nothing but scanning a new code.
- **Ask for a link with the time it lasts**, and say what the patient will see: "Ask Sofia for a link to her records for 2 hours. She answers on her phone." While waiting: "Waiting for Sofia's answer." A no is shown as "Sofia did not give a link"; nothing more.
- **Open a link the way a link is opened**: in the browser, in a tab of its own. Do not copy what it shows into the app's own records unless the doctor does it by hand, as they would from paper.
- **Use Spine's name as a word, not a logo.** Write "Spine" in the app's own type and colours. Do not use Spine's mark, its colours as the app's, or wording that makes the app look like part of Spine ("Spine Clinic"). The app is the clinic's; Spine is where the patient keeps their documents.
- **Not for emergencies.** Nothing the app sends to Spine is read by anyone at Spine, and a patient may open it days later. Do not use it for anything urgent, and say so where staff could think otherwise.
- **Keep the token like a password.** It is stored encrypted at rest, never shown, never logged, and never sent anywhere but the Spine server it came with.

## The protocol

Everything is JSON over HTTPS to the Spine server the code names (`server` in the code), with no account and no cookie. The inbox's token is the app's only proof, sent as `Authorization: Bearer <token>`. These routes answer pages of any origin, so the app may be a web page.

The cryptography is libsodium's (any binding: `libsodium-wrappers` in JavaScript, `pynacl` in Python, `sodium-native`, `libsodium` itself). Every byte string on the wire is base64url without padding.

### 1. The app's keys

Once, when the app is installed for a clinic, make and keep:

- a signing key pair, Ed25519 (`crypto_sign_keypair`): the clinic's identity to every patient it connects with;
- a box key pair, X25519 (`crypto_box_keypair`): what a patient's reply is sealed to.

Keep the private halves as you keep the clinic's other secrets. A patient's device pins the signing key on the first delivery, and after that refuses anything signed with another; a clinic that loses its key asks each patient to connect again.

### 2. The code

The code the patient shows is an address: `https://<server>/inbox#<data>`. `<data>` is base64url of this JSON:

```json
{ "v": 1, "server": "https://spinevault.eu", "inbox": "<id>", "key": "<the inbox's X25519 public key>", "token": "<token>" }
```

Keep all four with the patient's file. Check that `server` is the Spine server you expect before using it, and never follow it anywhere else. A phone's camera that opens the address shows a page saying it is for a clinic's software; the part after `#` never reaches the server.

### 3. Is the inbox open?

`GET /api/inbox/<inbox>` with the token. `200 { "state": "open", "public_key": "…" }`, or `404` when the patient disconnected the app (or the token is wrong: the two are not told apart). Ask before sending, and treat a 404 as "disconnected by the patient".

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
    "files": [ { "name": "plan.pdf", "type": "application/pdf", "data": "<the file's bytes>" } ]
  }
}
```

Then:

1. `sig` = `crypto_sign_detached(<the envelope string's UTF-8 bytes>, <the signing private key>)`.
2. `signed` = the JSON `{ "envelope": "<the envelope string, as signed>", "sig": "<sig>" }`. The envelope stays a string: what is verified is exactly the bytes that were signed.
3. `body` = `crypto_box_seal(<signed's UTF-8 bytes>, <the inbox's public key from the code>)`.
4. `POST /api/inbox/<inbox>/deliveries` with the token and `{ "body": "<body>" }`.

Files are PDFs or images (JPEG, PNG, HEIC), at most twenty, and the sealed body at most eight megabytes; send a large visit in several deliveries. Answers: `200 { "ok": true, "at": … }`; `400` for a body that is not one; `404` disconnected; `429 { "code": "full" }` when thirty deliveries (or eighty megabytes) wait for the patient's device, which takes them in when Spine is next open: try again later, and tell the staff the patient has not opened Spine.

### 5. Asking for a link for the visit

The same envelope, with `"kind": "link_request"` and, in place of `visit`:

```json
"request": { "hours": 2, "note": "For today's visit at 14:00." }
```

`hours` is from 1 to 720. Sign, seal and send it as a visit. Then ask for replies:

`GET /api/inbox/<inbox>/replies` with the token: `200 { "replies": [ { "body": "…", "at": "…" } ] }`. Each reply is given once and then removed; ask every few seconds while waiting at the desk, and stop after a few minutes. A reply's `body` is a nonce (`crypto_box_NONCEBYTES`, 24 bytes) followed by a box; open it with `crypto_box_open_easy(<box>, <nonce>, <the inbox's public key>, <the app's box private key>)`. It opens only if the patient's device made it, and holds:

```json
{ "v": 1, "kind": "link", "address": "https://spinevault.eu/share/<id>#<key>", "until": "2026-12-09T16:00:00.000Z" }
```

or `{ "v": 1, "kind": "declined" }`. Open `address` in a browser; it ends at `until`, and the patient sees each time it is opened, from which country, and what was read.

### 6. Disconnection

The patient disconnects in Spine. Every route then answers `404` for that inbox, whatever was waiting is removed, and the app shows the patient's file as disconnected. There is nothing for the app to call to disconnect itself: it forgets the code.

## Testing an app

Run a Spine of your own (`docs/self-host.md`), make an account, connect the app with a code from that account, and send to it. `web/src/crypto/inbox.test.ts` plays the app's side of every step above in TypeScript, from this page alone, and is the reference when a byte does not match.

## What Spine keeps

The server keeps the hash of the token, whose records the inbox is for (a random id), the sealed deliveries until the patient's device takes them in, the sealed replies until the app takes them, and when the inbox was made, last written to and ended. It opens none of them. The name the patient gave the clinic is shown only to the patient. Deleting the patient's account removes all of it.
