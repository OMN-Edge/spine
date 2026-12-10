# The clinic backbone

Spine can keep a clinic's own records for the clinic's app: patients' charts, X-rays, treatment plans, whatever the app keeps. The app seals each record on the staff's devices with the clinic's key before it is sent, and Spine never holds that key, so Spine stores what it cannot read. The app is the clinic's medical software; Spine is where its locked boxes are kept. This page is for whoever builds such an app, and is the whole of what they need. The app signs its staff in with Spine first ([integrations.md](integrations.md)); the security entry is SECURITY.md **M-62**.

## What the backbone does, and what it does not

- **Keeps records the app sealed**, by the clinic's own id for each patient's file, in versions: a change is a new record, nothing is overwritten. Spine sees the file ids, sizes, times and who wrote each record, never what is in it.
- **Keeps who works in the clinic**: an owner, admins and members, each a Spine account, each with a key pair their device made for the clinic. The clinic's key is sealed to each of them, and to a recovery key printed once for the owner.
- **Keeps a log** of who listed, opened or wrote which file and record, and when, written by the server from the requests themselves. The owner and admins read it. A clinic must keep one; this is it.
- **Does not** read, search, sort or check what is in a record; does not hold the clinic's key, and cannot open a record for anyone who lost theirs; does not keep a record for a patient (a patient's own Spine is theirs, and separate: the app sends them a copy of a visit through [integrations.md](integrations.md)).

A clinic that loses every device of every member and its printed recovery key loses its records: nobody, Spine included, can open them. The app must say so when the clinic is set up, and ask the owner to keep the recovery key where they keep the clinic's other important papers.

## Keys

All with libsodium, every byte string base64url without padding.

- **The clinic's key** `K`: 32 random bytes (`crypto_secretbox_keygen`), made on the owner's device when the clinic is set up. A new version of it is made whenever someone is removed (step 6); each version has a number, from 1.
- **A member's key pair**: X25519 (`crypto_box_keypair`), made on their device when they join. The private half stays on that device, kept as the app keeps its other secrets.
- **The recovery key** `R`: 32 random bytes, shown to the owner once (as words, a QR code, or both) and never sent anywhere. It makes a key pair, `crypto_box_seed_keypair(R)`, whose public half Spine keeps with the clinic.
- **Sealed to a member**: `crypto_box_seal(K, <member's public key>)`.
- **Sealed to the recovery key**: each version of `K`, `crypto_box_seal(K, <the recovery key's public half>)`, once, when that version is made. Anyone who makes a version (an admin too) can seal it there without knowing `R`, and Spine never replaces one, so nobody can take the owner's way back from them.
- **A record**: `nonce || crypto_secretbox_easy(<the record's bytes>, nonce, K)` under the clinic's latest key version, sent with that version's number. A record keeps the version it was sealed with; reading one, the app opens the version it names.

The app should also make its file ids say nothing: a keyed hash of its own patient id under version 1 of `K` (`crypto_generichash(32, <patient id>, K1)`), so Spine sees no patient's number and the id stays the same after the key moves on. And it should put the clinic's id and the file id inside each record before sealing it, and check them when it opens one, so a record shown under another file is noticed.

## The protocol

Every route answers pages of any origin and takes no cookie. They are under `https://<server>/api/backbone/`, and every one but the first takes `Authorization: Bearer <session>`. A route of a clinic the person is not in answers `404`, one their role does not allow `403` (or `404` for a member the role may not touch).

### 1. A session

Sign the person in with Spine with the scopes `openid clinic` ([integrations.md](integrations.md), step 2), then `POST /api/backbone/sessions` with `{ "access_token": "<the access token>" }`. The answer is `{ "session": "…", "expires_at": "…" }`, good for twelve hours; sign in again after. A session stops working when the person ends what they allowed the app, or when Spine closes the app (one waiting for a person after its builder changed it keeps working).

`GET /api/backbone/clinics` lists the clinics the person is in through this app, each with `me` (their member id, role and public key).

### 2. Setting a clinic up

On the owner's device: make `K`, a key pair, and `R`; show `R` once. Then `POST /api/backbone/clinics` with `{ "name", "public_key", "wrapped": <K sealed to the public key>, "recovery_key": <the recovery key's public half>, "recovery_wrapped": <K sealed to it> }`. The answer names the clinic (`clinic.id`, key version 1) and the owner's member id. Five clinics at most for each owner.

`GET /api/backbone/clinics/<id>` answers the clinic, `me`, and `keys`: each version of `K` sealed to this member (`crypto_box_seal_open` with their key pair). The owner and admins also get `members`; the owner also gets `recovery`: each version sealed to the recovery key.

### 3. Records

- `POST /api/backbone/clinics/<id>/files/<file>/records` with the sealed record as `application/octet-stream` (20 MB at most) and `X-Key-Version: <version>` (a browser app reads it back: the header is exposed). `file` is 1 to 64 characters of `A-Za-z0-9_-`. The answer is the record's id, size and time. `413 { "code": "full" }` when the clinic holds all it may (1 GB unless the operator set otherwise), `507` when the server is short of room.
- `GET /api/backbone/clinics/<id>/files?after=<file>` lists file ids, how many records each has, and when the last was written, 200 at a time in order.
- `GET /api/backbone/clinics/<id>/files/<file>/records?before=<time>` lists a file's records, newest first, 500 at a time.
- `GET /api/backbone/clinics/<id>/records/<record>` answers the sealed bytes, with `X-Key-Version`.

Every one of these is in the log.

### 4. People

- The owner or an admin makes an invitation: `POST /api/backbone/clinics/<id>/invites` with `{ "role": "member" }` (the owner may also make `"admin"`). The answer has a `code`, good once, for a week; give it to the person (a QR code at the clinic, a message).
- The person, signed in to the app, makes a key pair on their device and sends `POST /api/backbone/invites/accept` with `{ "code", "public_key" }`. They are a member now, with no key yet.
- The owner's or an admin's device seals each version of `K` to the new public key and sends `PUT /api/backbone/clinics/<id>/members/<member>/keys` with `{ "version", "wrapped" }`, once for each version. An admin seals keys to members only; the owner to anyone. A version already sealed to someone is never replaced (`409 has_key`). Check the new member's public key with them before (show its first characters on both screens): it is what a server that lied would change.

### 5. The log

`GET /api/backbone/clinics/<id>/log?before=<time>`, for the owner and admins: `member_id`, `action` (`created`, `write`, `read`, `list`, `invited`, `joined`, `key_given`, `removed`, `rotated`, `recovered`, `owner_changed`, `account_deleted`), `target_id` (whom the step was about: a member, or the role invited), `file_id`, `record_id`, `at`, newest first, 200 at a time.

### 6. Removing someone

`DELETE /api/backbone/clinics/<id>/members/<member>` (the owner removes anyone but themselves; an admin removes members). What was sealed to them is deleted. They still know the versions of `K` they had, so make a new one at once: a new `K`, sealed to every active member and to `R`, sent as `POST /api/backbone/clinics/<id>/keys` with `{ "version": <the next number>, "wrapped": [{ "member_id", "wrapped" }, …], "recovery_wrapped": <the new K sealed to the recovery key's public half> }`. Spine refuses it unless it is the next version and names every active member and nobody else. Seal new records under the new version from then on; old records keep theirs.

### 7. When every device is lost

The owner signs in to the app with Spine on a new device and makes a new key pair; the app asks for `R`, makes its key pair, and opens each version in `recovery` (step 2's answer) with it. Then `PUT /api/backbone/clinics/<id>/me/key` with `{ "public_key", "wrapped": [{ "version", "wrapped" }, …] }` puts every version sealed to the new key pair, and the owner seals them to the others again (step 4). Only the owner can do this, and it is in the log.

## What Spine keeps

The clinic's name, the app it was set up through, its owner, the latest key version, the recovery key's public half and each version sealed to it; each member's account, role, public key, when they joined and were removed, and the key sealed to them; invitations by the hash of their code, for a week; sessions by the hash of their token, for twelve hours; each record's sealed bytes, size, file id, key version, who wrote it and when; and the log. It opens none of what was sealed.

When the owner's Spine account is deleted, the clinic passes to the member who holds the latest key, an admin first (or, if none holds it, to an admin, then the member who joined first), and the log says so; the recovery key stays the one printed when the clinic was set up, so the clinic keeps that paper whoever owns it (replacing the recovery key is not built yet). A clinic with nobody else in it is deleted with its records. If the app the clinic was set up through is closed by Spine or its builder's account is deleted, its sessions stop; the clinic's rows stay until the operator and the clinic agree what to do with them. A member's account deleted removes their membership and what was sealed to them.

## Before a clinic keeps real records here

Spine stores the clinic's records on the clinic's behalf, so the clinic and the operator sign a data-processing agreement (GDPR Art. 28) first; the clinic keeps its own duties (how long records are kept, what a patient may see of their file, the log). The operator should have a lawyer confirm what applies where the clinic is (in Romania: the electronic archiving law, Law 135/2007; NIS2, OUG 155/2024 and Law 124/2025; the EU's health data regulation for record systems). None of this is code.

## Testing an app

Try it on a test copy of Spine first, as [integrations.md](integrations.md#testing-an-app) says: `sandbox-people` makes a front-desk account (`desk@example.test`) besides the developer's, so a clinic can have two members. Every route here is also in the description at `/api/openapi.json` and in Spine's documentation MCP server ([integrations.md](integrations.md), "For developers"). `server/src/__tests__/backbone.test.ts` plays an app's side of every step above with the server, and `web/src/crypto/backbone.test.ts` the keys: the clinic's key sealed to members and to the recovery key, records under it, a new version after someone leaves, and the owner's recovery on a new device.
