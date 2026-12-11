# The clinic backbone

Spine can keep a clinic's own records for the clinic's app: patients' charts, X-rays, treatment plans, whatever the app keeps. The app seals each record on the staff's devices with the clinic's key before it is sent, and Spine never holds that key, so Spine stores what it cannot read. The app is the clinic's medical software; Spine is where its locked boxes are kept. This page is for whoever builds such an app, and is the whole of what they need. The app signs its staff in with Spine first ([integrations.md](integrations.md)); the security entry is SECURITY.md **M-62**.

## What the backbone does, and what it does not

- **Keeps records the app sealed**, by the clinic's own id for each patient's file, in versions: a change is a new record, nothing is overwritten. Spine sees the file ids, sizes, times and who wrote each record, never what is in it.
- **Keeps who works in the clinic, and what each opens**: an owner and admins (who run it), doctors (anyone who treats: a nurse or an assistant too) and the front desk, each a Spine account, each with a key pair their device made for the clinic. A patient's care file has a key of its own, sealed only to those who open it: its care team, and the owner and admins if the clinic chose so. The front desk works in shared files and asks to open a care file for some hours. Everything is also sealed to a recovery key printed once for the owner.
- **Refuses** a care file's records to anyone who does not open it, so the rule holds on the server as well as in the keys.
- **Keeps a log** of who listed, opened or wrote which file and record, who asked to open a file and who gave it, and when, written by the server from the requests themselves. The owner and admins read it. A clinic must keep one; this is it.
- **Does not** read, search, sort or check what is in a record; does not hold the clinic's key, and cannot open a record for anyone who lost theirs; does not keep a record for a patient (a patient's own Spine is theirs, and separate: the app sends them a copy of a visit through [integrations.md](integrations.md)).

A clinic that loses every device of every member and its printed recovery key loses its records: nobody, Spine included, can open them. The app must say so when the clinic is set up, and ask the owner to keep the recovery key where they keep the clinic's other important papers.

## Keys

All with libsodium, every byte string base64url without padding.

- **The clinic's key** `K`: 32 random bytes (`crypto_secretbox_keygen`), made on the owner's device when the clinic is set up, and sealed to every member. It seals the shared files (the front desk's file of each patient: name, phone, appointments; and every file when the clinic chose `everyone`). A new version of it is made whenever someone is removed (step 7); each version has a number, from 1.
- **A care file's key** `F`: 32 random bytes, made by whoever makes the file (the front desk can, for a new patient), sealed to each person who opens the file and to the recovery key's public half, and to nobody else. A new version is made whenever someone who held it leaves the file (step 4); each version has a number, from 1.
- **A member's key pair**: X25519 (`crypto_box_keypair`), made on their device when they join. The private half stays on that device, kept as the app keeps its other secrets.
- **The recovery key** `R`: 32 random bytes, shown to the owner once (as words, a QR code, or both) and never sent anywhere. It makes a key pair, `crypto_box_seed_keypair(R)`, whose public half Spine keeps with the clinic.
- **Sealed to a member**: `crypto_box_seal(K, <member's public key>)`.
- **Sealed to the recovery key**: each version of `K`, `crypto_box_seal(K, <the recovery key's public half>)`, once, when that version is made. Anyone who makes a version (an admin too) can seal it there without knowing `R`, and Spine never replaces one, so nobody can take the owner's way back from them.
- **A record**: `nonce || crypto_secretbox_easy(<the record's bytes>, nonce, <key>)`, where the key is the clinic's latest version for a shared file and the file's own latest version for a care file, sent with that version's number. A record keeps the version it was sealed with; reading one, the app opens the version it names.

The app should also make the ids of its shared files say nothing (every member holds `K`, so each can work out a patient's ids; a care file's id is made by Spine, at random): a keyed hash of its own patient id under version 1 of `K` (`crypto_generichash(32, <patient id>, K1)`), so Spine sees no patient's number and the id stays the same after the key moves on. And it should put the clinic's id and the file id inside each record before sealing it, and check them when it opens one, so a record shown under another file is noticed.

## The protocol

Every route answers pages of any origin and takes no cookie. They are under `https://<server>/api/backbone/`, and every one but the first takes `Authorization: Bearer <session>`. A route of a clinic the person is not in answers `404`, one their role does not allow `403` (or `404` for a member the role may not touch).

### 1. A session

Sign the person in with Spine with the scopes `openid clinic` ([integrations.md](integrations.md), step 2), then `POST /api/backbone/sessions` with `{ "access_token": "<the access token>" }`. The answer is `{ "session": "…", "expires_at": "…" }`, good for twelve hours; sign in again after. A session stops working when the person ends what they allowed the app, or when Spine closes the app (one waiting for a person after its builder changed it keeps working).

`GET /api/backbone/clinics` lists the clinics the person is in through this app, each with `me` (their member id, role and public key).

### 2. Setting a clinic up

On the owner's device: make `K`, a key pair, and `R`; show `R` once. Then `POST /api/backbone/clinics` with `{ "name", "public_key", "wrapped": <K sealed to the public key>, "recovery_key": <the recovery key's public half>, "recovery_wrapped": <K sealed to it>, "access" }`. `access` is who opens a patient's care file (step 4): `care_team_and_admins` (the care team, the owner and admins; the default), `care_team` (the care team alone), or `everyone` (no care files: every member opens every file under `K`). The answer names the clinic (`clinic.id`, key version 1, `access`) and the owner's member id. Five clinics at most for each owner.

`GET /api/backbone/clinics/<id>` answers the clinic, `me`, `keys` (each version of `K` sealed to this member: `crypto_box_seal_open` with their key pair) and `members` (each one's id, role and public key: a care file's key is sealed to them by whoever makes it). The owner also gets `recovery`: each version sealed to the recovery key.

### 3. Records

- `POST /api/backbone/clinics/<id>/files/<file>/records` with the sealed record as `application/octet-stream` (20 MB at most) and `X-Key-Version: <version>` (a browser app reads it back: the header is exposed). `file` is 1 to 64 characters of `A-Za-z0-9_-`; a file the clinic does not have yet is made shared by its first record (a care file is made first, in step 4). A care file takes records from those who open it for good, under its latest version (`400 version` otherwise, `403 ask` for someone who does not write it, `409 rotate` while it waits for a new version). The answer is the record's id, size and time. `413 { "code": "full" }` when the clinic holds all it may (1 GB unless the operator set otherwise), `507` when the server is short of room.
- `GET /api/backbone/clinics/<id>/files?after=<file>` lists the files this member opens (every shared file, and the care files they are on, were given for now, or open as owner or admin when the clinic chose so), each with its `kind`, key version, whether it is `stale`, how many records it has, its current state's id (`state_id`, below) and when the last record was written, 200 at a time in order.
- `GET /api/backbone/clinics/<id>/files/<file>/records?before=<time>` lists a file's records, newest first, 500 at a time.
- `GET /api/backbone/clinics/<id>/records/<record>` answers the sealed bytes, with `X-Key-Version`.

**A file's current state.** Besides its records, a file can hold one state: whatever the app wants to read back whole in one call, such as what it knows of the patient now, rather than work it out from many records. The app seals it as it seals a record (usually JSON before sealing; Spine never sees which) and replaces it whole:

- `PUT /api/backbone/clinics/<id>/files/<file>/state`, the same as writing a record (the same body, `X-Key-Version`, who may write it, and the same answers), 256 KB at most (`413 too_big`; keep larger things as records), with `X-Replaces: <the id of the state it replaces>`, or `none` for the file's first. Spine takes it only if that is still the current one: when someone else saved in between, it answers `409 { "code": "changed", "state_id" }`, and the app reads the newer state, applies its change to it, and saves again. Nobody's change is lost without being seen.
- `GET /api/backbone/clinics/<id>/files/<file>/state` answers the current state's sealed bytes, with `X-Key-Version` and `X-State-Id` (what the next save sends as `X-Replaces`), or `404 { "code": "none" }`.
- `GET /api/backbone/clinics/<id>/files/<file>/states?before=<time>` lists every state the file has had, the current one first, 500 at a time: a state replaced is kept, so the clinic can show what it was on a day. Each is read as a record, by its id. States are not in the file's records list, and they count toward the clinic's room as records do.

A care file's records and state answer `403 { "code": "ask" }` to someone who does not open it: the app offers to ask (step 4). Every one of these is in the log.

### 4. Care files and who opens them

A patient's care file is what the clinic writes about their treatment: the chart, notes, X-rays. It has a key of its own, so only the people the clinic chose can open it, and Spine refuses its records to anyone else as well.

| Who | A shared file | A care file, `care_team_and_admins` | A care file, `care_team` |
|---|---|---|---|
| Its care team (doctors, or the owner or an admin who treats) | opens, writes | opens, writes | opens, writes |
| The owner and admins | opens, writes | open, write | ask (the owner keeps the printed key's way back) |
| A doctor not on its care team | opens, writes | asks | asks |
| The front desk | opens, writes | asks | asks |

- **Making one.** Any member's device makes `F`, seals it to each person who opens the file (its care team, and the owner and admins when `access` is `care_team_and_admins`) and to the recovery key's public half, and sends `POST /api/backbone/clinics/<id>/files` with `{ "care_team": [<member ids>], "keys": [{ "member_id", "wrapped" }, …], "recovery_wrapped" }`. Spine answers the file's id, made at random so nobody can take a patient's id first: the app keeps it inside the patient's sealed desk file, which is how the desk and the doctors find it. The front desk can make the care file of a new patient this way; since it made version 1, the file starts `stale`, and its first record waits for a new version made by someone who opens it (step "Taking someone off" below), which the desk never knew. Spine refuses a care team with someone of the front desk (`400 care_team`) and a key list that does not name exactly those who open it (`409 members`, with `openers`: whom it must be sealed to). A clinic whose `access` is `everyone` makes none (`409 everyone`).
- **Opening one.** `GET /api/backbone/clinics/<id>/files/<file>` answers the file and `access` (`write`, `read` while an ask is given, or null), and is in the log. One who opens it also gets `care_team`, `keys` (each version of `F` sealed to them) and `missing` (who opens it and has no key of its latest version yet); one who does not learns only that the file exists, to ask. The owner also gets `care_team` and `recovery`: each version sealed to the recovery key.
- **Adding someone.** A device that holds `F` seals every version to them: `PUT /api/backbone/clinics/<id>/files/<file>/members/<member>` with `{ "keys": [{ "version", "wrapped" }, …] }`, once for all versions. It puts a doctor, an admin or the owner on the care team, or gives keys to one who opens it already (an admin who joined, after the clinic opened care files to admins again). The front desk is never put on a care team (`403 desk`): it asks. Giving someone what they hold already answers `409 has_key`.
- **Taking someone off.** `DELETE /api/backbone/clinics/<id>/files/<file>/members/<member>`, by anyone on the care team, the owner or an admin; refused when nobody would open it (`409 last`). The file is `stale` from then on: no record is taken until someone who opens it makes a new version, `POST /api/backbone/clinics/<id>/files/<file>/keys` with `{ "version": <the next number>, "keys": [{ "member_id", "wrapped" }, …], "recovery_wrapped" }`, sealed to exactly those who open it; 200 versions at most for a file (after that, copy its records into a new care file). A file is stale too when someone who held its key leaves the clinic, their account is deleted, or the owner stops admins opening it.
- **Asking.** Someone who does not open a care file (the front desk with a patient at the counter, another doctor) sends `POST /api/backbone/clinics/<id>/files/<file>/asks`. Whoever opens it sees the ask in `GET /api/backbone/clinics/<id>/asks` (`waiting`; the one who asked sees theirs in `mine`), and gives it with `POST /api/backbone/clinics/<id>/asks/<ask>/give` and `{ "hours": 1 to 12, "keys": [<every version of F sealed to them>] }`, or declines it with `…/decline`. The one who asked reads the file, never writes it, until then; after, Spine refuses them its records. What they read in those hours they have seen: as with a paper chart handed over, it cannot be taken back, and the log says who asked, who gave, and what was opened.
- **Changing the choice.** The owner sends `PUT /api/backbone/clinics/<id>/access` with `{ "access" }`. From `care_team_and_admins` to `care_team`, what was sealed to the owner and admins who are not on a care team goes, and those files are stale until a new version. Back to `care_team_and_admins`, the owner and admins open care files again once someone who holds each key seals it to them (`missing`). A clinic with care files cannot go back to `everyone` (`409 care_files`): each keeps its care team.

The owner may seal a care file's key to someone, and make a new version, whoever opens it: with the printed recovery key their device opens every version (`recovery` above), which is the clinic's way back to a file whose only doctor left or lost every device. That step is in the log like any other.

Spine knows who is on each care team and who asked for what, by member ids and file ids: never who the patient is, if the app makes its file ids as the keys section says.

### 5. People

- The owner or an admin makes an invitation: `POST /api/backbone/clinics/<id>/invites` with `{ "role": "doctor" }` or `{ "role": "desk" }` (the owner may also make `"admin"`). The answer has a `code`, good once, for a week; give it to the person (a QR code at the clinic, a message).
- The person, signed in to the app, makes a key pair on their device and sends `POST /api/backbone/invites/accept` with `{ "code", "public_key" }`. They are a member now, with no key yet.
- The owner's or an admin's device seals each version of `K` to the new public key and sends `PUT /api/backbone/clinics/<id>/members/<member>/keys` with `{ "version", "wrapped" }`, once for each version. An admin seals keys to doctors and the front desk; the owner to anyone. A version already sealed to someone is never replaced (`409 has_key`). Check the new member's public key with them before (show its first characters on both screens): it is what a server that lied would change.

### 6. The log

`GET /api/backbone/clinics/<id>/log?before=<time>`, for the owner and admins: `member_id`, `action` (`created`, `write`, `state_write`, `read`, `list`, `invited`, `joined`, `key_given`, `removed`, `rotated`, `recovered`, `owner_changed`, `account_deleted`, `access_changed`, `file_created`, `care_added`, `care_removed`, `file_rotated`, `asked`, `ask_given`, `ask_declined`), `target_id` (whom the step was about: a member, the role invited, or the access chosen), `file_id`, `record_id`, `at`, newest first, 200 at a time.

### 7. Removing someone

`DELETE /api/backbone/clinics/<id>/members/<member>` (the owner removes anyone but themselves; an admin removes doctors and the front desk). What was sealed to them is deleted, they leave every care team and their asks go, and each care file whose key they held is stale until someone makes a new version of it (step 4). They still know the versions of `K` they had, so make a new one at once: a new `K`, sealed to every active member and to `R`, sent as `POST /api/backbone/clinics/<id>/keys` with `{ "version": <the next number>, "wrapped": [{ "member_id", "wrapped" }, …], "recovery_wrapped": <the new K sealed to the recovery key's public half> }`. Spine refuses it unless it is the next version and names every active member and nobody else. Seal new records under the new version from then on; old records keep theirs.

### 8. When every device is lost

The owner signs in to the app with Spine on a new device and makes a new key pair; the app asks for `R`, makes its key pair, and opens each version in `recovery` (step 2's answer) with it. Then `PUT /api/backbone/clinics/<id>/me/key` with `{ "public_key", "wrapped": [{ "version", "wrapped" }, …] }` puts every version sealed to the new key pair, and the owner seals them to the others again (step 5). Care files are opened the same way, file by file, from the `recovery` of each (step 4). Only the owner can do this, and it is in the log.

## What Spine keeps

The clinic's name, the app it was set up through, its owner, its choice of who opens care files, the latest key version, the recovery key's public half and each version sealed to it; each member's account, role, public key, when they joined and were removed, and the key sealed to them; invitations by the hash of their code, for a week; sessions by the hash of their token, for twelve hours; each file's id, kind and key version, each care file's care team and its key of each version sealed to each who opens it and to the recovery key, and each ask (who, which file, given until when or declined); each record's sealed bytes, size, file id, key version, whether it is a state, who wrote it and when, and each file's current state; and the log. It opens none of what was sealed.

When the owner's Spine account is deleted, the clinic passes to the member who holds the latest key, an admin first (or, if none holds it, to an admin, then the member who joined first), and the log says so; the recovery key stays the one printed when the clinic was set up, so the clinic keeps that paper whoever owns it (replacing the recovery key is not built yet). A clinic with nobody else in it is deleted with its records. If the app the clinic was set up through is closed by Spine or its builder's account is deleted, its sessions stop; the clinic's rows stay until the operator and the clinic agree what to do with them. A member's account deleted removes their membership and what was sealed to them.

## Before a clinic keeps real records here

Spine stores the clinic's records on the clinic's behalf, so the clinic and the operator sign a data-processing agreement (GDPR Art. 28) first; the clinic keeps its own duties (how long records are kept, what a patient may see of their file, the log). The operator should have a lawyer confirm what applies where the clinic is (in Romania: the electronic archiving law, Law 135/2007; NIS2, OUG 155/2024 and Law 124/2025; the EU's health data regulation for record systems). None of this is code.

## Testing an app

Try it on a test copy of Spine first, as [integrations.md](integrations.md#testing-an-app) says: `sandbox-people` makes a front-desk account (`desk@example.test`) and a doctor's (`dentist@example.test`) besides the developer's, so a clinic can have a doctor, the desk and an owner. Every route here is also in the description at `/api/openapi.json` and in Spine's documentation MCP server ([integrations.md](integrations.md), "For developers"). `server/src/__tests__/backbone.test.ts` plays an app's side of every step above with the server, and `web/src/crypto/backbone.test.ts` the keys: the clinic's key sealed to members and to the recovery key, records under it, a new version after someone leaves, the owner's recovery on a new device, and a care file's own key: its care team, the desk given it, and the recovery key.
