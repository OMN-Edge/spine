# Setup guide

From a fresh machine to a running instance. Allow an hour, most of it waiting for DNS and the certificate. The short version is in the [readme](../README.md); this adds what you need to decide, and what to do when something refuses to start.

## 0. Decide first

| Question | Options | Default |
|---|---|---|
| Who gets accounts? | **You, from the command line**, or **anyone, by signing up** (needs email, step 5) | You |
| Where does inference run? | Behind **the relay** (step 3), with **Anthropic** (simplest, API key) or **Vertex AI in the EU** (needs a Google Cloud project, [docs/deployment-gcp.md](deployment-gcp.md)) | Anthropic |
| May page images leave the machine? | **No**: typed PDFs work fully; a scan has no text unless you set `SPINE_PARSER=ocr`, and handwriting then reads poorly. **Yes, for pages that need it**: `hybrid` | No |

The third is the one to think about. With the default, text goes to the model and never a page image, from the owner's device through the relay: the text of each page pair, to decide boundaries, and each document's full text, to extract it. Chat, translation and linking are on by default and send text too: a question with the matching documents' summary cards, notes and results; a document's extracted text and notes, to translate it; summary cards, to look for links. Each can be turned off (`SPINE_CHAT`, `SPINE_TRANSLATION`, `SPINE_LINKING` in [configuration.md](configuration.md)). With `hybrid`, a page image is sent only when the page has no text layer **and** local OCR could not read it confidently. If your data must stay in the EU, use Vertex at an `eu` endpoint: the Anthropic adapter has no such commitment.

## 1. What you need

- A Linux machine with `apt` (Raspberry Pi OS bookworm or Debian/Ubuntu). A Pi is enough.
- A **domain name** pointing at the machine (an `A` record), and, if it is at home, your router forwarding **ports 80 and 443** to it. Let's Encrypt needs 80 to issue the certificate.
- A **relay** for model calls and an **API key** for its provider (step 3). The relay is a second small service: on this machine (`install.sh -r`, and a second hostname pointed here, `relay.<domain>`), or elsewhere ([relay.md](relay.md): Cloud Run, or any host that runs the image `relay.Dockerfile` builds).
- `git` and `sudo`.

## The short way

```bash
git clone <your repository URL> spine && cd spine
sudo SPINE_DOMAIN=spine.yourdomain.com ./install.sh -a
```

`-a` runs every step below in order: `-d` (dependencies), `-e` (writes `.env` with generated secrets, and `relay.env` if you give it an Anthropic API key; it asks for the key and the domain when they are not in the environment, and never overwrites either file), `-b` (build, as you, not as root), `-s` (services), `-r` (the relay on this machine, when `relay.env` exists) and `-n` (nginx and the certificates, with the distribution's nginx and certbot when `../packages/nginx` is not there; `SPINE_CERT_EMAIL` gives Let's Encrypt an address for expiry notices). Point the domain, and `relay.<domain>` when the relay runs here, at the machine first, or the certificates cannot be issued. Then create your account (step 5). Each step can still be run on its own, as the rest of this guide does; run `-a` again after fixing whatever stopped it. Vertex, reading scans and open signup are edits to `.env` or `relay.env` afterwards (step 3), then `sudo ./install.sh -s -r`.

## 2. Install

```bash
git clone <your repository URL> spine && cd spine

sudo ./install.sh -d      # Node (22, 24 or 26), curl, certificates and python3 (for node-gyp)
./install.sh -b    # builds the shared core, the web app and the server (a few minutes on a Pi)
```

`-d` does **not** install nginx or certbot; step 6 does.

## 3. Configure

```bash
cp .env.example .env
nano .env
```

The minimum for the server:

```bash
SESSION_SECRET=<output of: openssl rand -base64 48>
SPINE_DOMAIN=spine.yourdomain.com
SPINE_RELAY_URL=https://your-relay.example     # where devices send model calls (below)
SPINE_RELAY_SECRET=<output of: openssl rand -base64 48>   # the same value on the relay
```

`./install.sh -e` writes this file for you, secrets generated (and `relay.env`, below, if you give it a provider key); it leaves an existing `.env` alone.

The server holds no model credential and calls no model. Devices send their model calls to the **relay**, which holds the provider's credential. To run it on this machine, give it a hostname of its own pointed here, then:

```bash
# in .env
SPINE_RELAY_DOMAIN=relay.spine.yourdomain.com
SPINE_RELAY_URL=https://relay.spine.yourdomain.com
# relay.env (cp relay.env.example relay.env): the provider's key, which the server never reads
ANTHROPIC_API_KEY=sk-ant-...
```

and `sudo ./install.sh -r` after step 4 (`-n` in step 6 then adds its site and certificate). To run it elsewhere, deploy it from [relay.md](relay.md) with the same `SPINE_RELAY_SECRET` and the provider settings below (`ANTHROPIC_API_KEY`, or Vertex's), and put its address in `SPINE_RELAY_URL`. Without a relay the app works but a device cannot read documents with a model, chat or translate, and says so. The settings a device needs (`SPINE_LLM_MODEL`, `SPINE_PARSER`, `SPINE_CHAT` and the like; none of them a secret) are read from this `.env` and passed to each signed-in device.

`SESSION_SECRET` must be at least 32 characters and not the placeholder; the installer and the server both refuse otherwise. **Do not change it later without reading this**: it signs sessions *and* encrypts everyone's two-factor seeds, so changing it signs everyone out and breaks authenticator codes (recovery codes still work; SECURITY.md S-21).

### Vertex AI instead of Anthropic

Complete the [GCP checklist](deployment-gcp.md#setup-checklist) first, then set these **on the relay** (in `relay.env` when it runs here; docs/relay.md):

```bash
SPINE_LLM_PROVIDER=vertex
SPINE_LLM_ENDPOINT=aiplatform.eu.rep.googleapis.com
SPINE_LLM_REGION=eu
SPINE_LLM_PROJECT=your-gcp-project
GOOGLE_APPLICATION_CREDENTIALS=/etc/spine/vertex-sa.json   # service-account key file
```

and a model Vertex serves in the server's `.env`, `SPINE_LLM_MODEL=gemini-3.8-flash`: a device names the model with every call, as the server told it, and the relay refuses one it does not offer. A relay beside the server reads `.env` too; one elsewhere needs the same value in its own settings.

There are no defaults on purpose. The relay **refuses to start if `GOOGLE_API_KEY`, `GEMINI_API_KEY` or `GOOGLE_GENAI_API_KEY` is set anywhere in its environment**, because that silently sends requests to a global endpoint. After the first real call, check the provider's request logs to confirm the EU host was used.

### Letting scans and handwriting be read (optional)

```bash
SPINE_PARSER=hybrid
SPINE_MULTIMODAL_ENABLED=true
```

Both lines are required (in the server's `.env`, which passes them to each device); `hybrid` without the second is refused at start. `hybrid` reads a page's text layer first and sends only the pages that have none to the model, as images.

- **Local OCR is optional.** By default `hybrid` tries Tesseract before the model. It runs in the browser (Tesseract.js) with the English and Romanian packs that ship with the web app; nothing is installed on the server. `SPINE_OCR=off` skips it and sends a page with no text layer straight to the model. `SPINE_PARSER=ocr` is OCR with no model at all: it needs neither switch, but it reads handwriting poorly.
- **The same switch allows two other things.** Signature stamps in a PDF are read as small cropped pictures (the doctor's name, specialty and professional code), never the whole page. Photos (JPEG or PNG) are accepted at upload and read by the model; without the switch a photo is refused.
- **Pages a model read carry an "AI" chip.** Its hint says the model gives the text and not where on the page it is, so nothing is highlighted on them.
- **The thresholds are first guesses.** After a few uploads, look at the `page routed` lines in the browser's console and adjust (see `.env.example`).

### Backups (recommended)

By default backups land beside `data/`, on the same disk, which protects against mistakes but not a dead disk. Point them at another one:

```bash
SPINE_BACKUP_DIR=/var/backups/spine     # e.g. the SD card, when the repository is on a USB drive (or the other way round)
```

`install.sh -s` creates it and gives the backup service and the web service write access to it (`ReadWritePaths=` in `systemd/spine-backup.service` and `systemd/spine-web.service`: deleting an account removes its copy there); run it again after changing the setting. The repository itself can be on a drive mounted at boot (`/mnt/...`): the services wait for the mount (`RequiresMountsFor=`). Not under `/home`, which the units hide (`ProtectHome=true`), and on a Linux filesystem such as ext4, since the installer sets owners and SQLite needs real file locks.

## 4. Start the services

```bash
sudo ./install.sh -s
```

This installs and starts `spine-web` (port 3000, loopback only) and a daily backup timer (the database and the sealed vault). It also downloads the country file that a share link's access log reads (`data/geoip/country.mmdb`, 8 MB, public domain, from GitHub), and the backup timer refreshes it daily; if the download fails nothing else does, and countries show as unknown until the next one. `SPINE_GEOIP_DB` names a file of your own instead, and nothing is then downloaded. It stops with a list of problems if the secret is unsafe. Check:

```bash
systemctl is-active spine-web spine-backup.timer
journalctl -u spine-web -n 30
```

The log should contain `model settings given to devices` (the model and the other models offered, whether embeddings are on, the parser and whether page images may leave, as a device is told; the provider and its endpoint are in the relay's own `relay ready` line) and, with no account yet, a warning to create one. The server calls no model and reads no page: the parser and the model calls run on the device and the relay, so their logs are the browser's console and the relay's own.

## 5. Create accounts

**From the command line** (always works, needs no email):

```bash
cd server
npm run cli -- create-user you@example.com   # prints a password once; change it in Account
```

Add `--password-stdin` to choose the password (12 characters or more).

The other operator commands, all run from `server/`:

```bash
npm run cli -- list-users
npm run cli -- set-password you@example.com  # an account with no vault only; signs that user out everywhere
npm run cli -- reset-link you@example.com    # a one-time link to choose a new password
npm run cli -- approve-user you@example.com  # an account waiting under SPINE_REGISTRATION=approval
npm run cli -- allow-signup you@example.com  # let an address in before it asks (14 days, --days= up to 90): approved when it confirms by the link; needs a mailer
npm run cli -- allowed-signups              # the addresses allowed and until when; allow-signup-remove <email> takes one off
npm run cli -- disable-2fa you@example.com   # lost phone and recovery codes
npm run cli -- delete-user you@example.com   # says what it would remove; add --yes to do it
```

**Or let people sign up.** This needs a mail provider; the server refuses `open` registration without one. With [Brevo](https://www.brevo.com):

1. Create an account. The free plan allows 300 emails a day.
2. Under *Settings → Senders, Domains, IPs → Domains*, add your domain and publish the DNS records Brevo gives you. DKIM is the one that matters; without it mail may be sent from Brevo's own domain or land in spam.
3. Create an **API key** (not the SMTP key, which is a different credential).
4. In `.env`:

   ```bash
   SPINE_REGISTRATION=open
   SPINE_MAILER=brevo
   BREVO_API_KEY=xkeysib-...
   SPINE_MAIL_SENDER="Spine <notices@yourdomain.com>"
   ```

   The sender name is visible in the recipient's inbox and to Brevo. The product's name is what people recognise, and a mail from a name they do not know, in a language they may not read, looks like a fraud; a neutral name reveals less, but the subjects and every mail's words say Spine anyway. The links in the mail point at `SPINE_DOMAIN`.
5. `sudo systemctl restart spine-web`, then sign up once yourself and follow the link.

Without a mailer, a user who forgets their password gets a one-time link from you: `npm run cli -- reset-link them@example.com`.

## 6. HTTPS and nginx

Spine needs any nginx, and a certificate at `/etc/letsencrypt/live/<domain>/`. `sudo ./install.sh -n` does two things:

1. If a folder `../packages/nginx` exists next to `spine`, it **runs** `nginx-domains.sh cert <domain>` from it (as a separate command, not sourced). That script gets the Let's Encrypt certificate with certbot. If the folder is missing, the installer gets the certificate itself with the distribution's certbot (below, "Without it").
2. It writes Spine's own site config from `nginx/spine.conf` with your domain filled in, enables it and reloads nginx.

So the packages repository is optional: it is the author's way to build nginx and obtain the certificate. Use it, or do those parts yourself.

**With the packages repository**, cloned next to `spine`:

```bash
# from the directory that contains spine/
git clone https://gitlab.com/alexcocinda/packages.git
cd packages/nginx
./install.sh -v 1.28.0 -d          # builds nginx from source and installs its dependencies
sudo apt-get install -y certbot    # the package uses certbot but does not install it
cd ../../spine
sudo ./install.sh -n
```

The nginx version is the stable one the package's readme names; check it for a newer one.

**Without it**, `sudo ./install.sh -n` installs the distribution's nginx and certbot if they are missing, adds the `main` log format the site config names (a file of its own in `/etc/nginx/conf.d/`), gets each certificate with `certbot certonly --standalone` (nginx stopped for the minute it takes; `SPINE_CERT_EMAIL` for expiry notices) unless it exists, and writes the site config, filling in the relay's address for the page's content security policy, the optional repository redirects, which a plain copy of `nginx/spine.conf` would leave as placeholders.

With the relay on this machine (`SPINE_RELAY_DOMAIN` in `.env`), `-n` does the same for its name and writes `nginx/spine-relay.conf` as its site.

Either way, certbot renews on its own timer. Check from another machine:

```bash
curl -sI https://spine.yourdomain.com | head -3          # 200 or a redirect, valid certificate
curl -s  https://spine.yourdomain.com/api/auth/options    # JSON about registration
```

## 7. First use

Open `https://<your domain>`, sign in, and:

1. **Account → Two-factor sign-in → Set up.** Scan the QR code with an authenticator app, enter the first code, and save the ten recovery codes somewhere safe. It is optional, per user, and worth doing on any instance reachable from the internet.
2. **Upload** a PDF and watch it split into documents. Review the extracted fields. Your records are read on this device and saved to the server sealed; the first time, you also get a recovery kit, which is the only way back into your records if you forget the password.
3. The language switcher is in the top bar. A document in another language is translated when you open it, and the result is kept; `SPINE_TRANSLATION=off` stops that (see `.env.example`), because translating sends the document's extracted text and your notes to the model provider.
4. If a scan came out wrong and you enabled `hybrid`, open it and use **Read again → Read page with AI** (or **Read whole document**).
5. **Share links** creates an expiring link for a doctor, scoped to everything, a tag (picked from a dropdown), a hospital stay or visit, documents you pick from a list, or a date range. The recipient needs no account and gets the timeline, the document pages and the trends, read-only; the page images (scans) only if you tick **With the scans of the pages** for that link, which is off by default because a scan shows the patient's ID number and phone.
6. **Library** tidies the tags, providers and tests the AI extracted (rename, merge, remove), beside **Doctors**.
7. **Upload → Export everything** downloads a zip of your whole archive; dropping that zip on Upload (here or on another instance) restores it without the AI. **Export** on a document page does the same for one document. Keep exports as private as the archive: they hold all of it.

## 8. Keeping it running

```bash
# after pulling new code
./install.sh -b && sudo systemctl restart spine-web   # and spine-relay, when it runs here

journalctl -u spine-web -f                                    # logs
sudo systemctl start spine-backup                             # a backup now, instead of waiting for the timer
```

- **Test a restore once**, before you need one: [SECURITY.md, Operational response](../SECURITY.md#operational-response).
- **Do not load real documents and then update across a schema change** other than a new column with a default, which is added when the database is opened. There is no migration runner yet, and an older-shaped database is refused at startup (it tells you how many records it holds). Look at the history of `core/src/store/sqlite/schema-accounts.ts` and `schema-records.ts` for changes before updating, and take a backup first. (The records schema is built by each device when it opens its vault; the server's database holds accounts only.)
- `sudo systemctl status` for any unit, and `npm run cli -- list-users` to see accounts.
- **The backup checks every vault object and its copy** against the checksum kept when it was stored. One whose bytes changed on the disk (a disk can do that without an error, more often on a USB stick or a power supply that sags) is put back from the backup's copy and said in the log (`journalctl -u spine-backup`); its damaged bytes are kept a week in `vault-damaged/`. **A backup that failed naming a vault object** found one it could not put back: its backup copy is damaged too, and the file is one its owner uploads again. `npm run cli -- check-vault` checks them all at once and says what the backup holds of each. `check-vault --record` gives a checksum to objects stored before checksums were kept, where their backup copy agrees.

## What the server keeps

The server keeps only what it cannot read. `DATA_DIR` moves it; the default is `<repo>/data`.

- `data/spine.db`: the SQLite database of accounts, sign-ins, the vault's index and share metadata. No record is in it.
- `data/vault/<user>/`: the sealed objects (a person's records and files, encrypted on their device).
- `data/shares/`: sealed share copies, removed when a link ends or is revoked.

The records themselves are in each owner's browser while it is open, and in the vault as ciphertext. A daily timer copies the database and the vault to `backups/` beside `data/`, keeping the last 7 snapshots (`SPINE_BACKUP_KEEP`); shares are not backed up on purpose. That protects against corruption and mistakes, not against losing the disk: point `SPINE_BACKUP_DIR` at removable or network storage for that (see Backups, step 3).

## When it will not start

The server checks its configuration before it does anything else and lists every problem.

| Message mentions | Cause |
|---|---|
| `SESSION_SECRET` | Missing, under 32 characters, or the placeholder |
| `SPINE_REGISTRATION=open` / `SPINE_MAILER` | Open signup needs a mailer; Brevo also needs `BREVO_API_KEY`, `SPINE_MAIL_SENDER` and `SPINE_DOMAIN` |
| `SPINE_MULTIMODAL_ENABLED` | `multimodal` or `hybrid` chosen without the second switch |
| `GOOGLE_API_KEY` and similar | One is set in the environment; unset it (Vertex only) |
| `SPINE_LLM_ENDPOINT` / region / project | Vertex needs all three stated (on the relay) |
| outdated database | Left over from an older shape; the message says whether it is safe to delete |
| uploads fail immediately | The browser's console (reading runs on the device); a PDF that cannot be opened (damaged or password-protected) fails the upload rather than being guessed at |
| certificate issuance fails | DNS not pointing here yet, or ports 80/443 not forwarded |
