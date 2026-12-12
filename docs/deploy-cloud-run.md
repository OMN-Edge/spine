# Deploying on Cloud Run: no machine, no downtime, from one account to a million

The server, the relay and the hourly work run as Cloud Run services and a job; the accounts are in Cloud SQL (Postgres) and the sealed bytes in a bucket. No instance holds anything: any can be replaced, and more added at any moment, which is what lets it grow without a person and be updated without downtime. The configuration is in [deploy/cloud-run/](../deploy/cloud-run/); for one machine with a disk, [deploy-gcp.md](deploy-gcp.md).

```
 browser ──► Cloud Run's front end ──► Cloud Run: spine ───┐            (the page, the accounts, the vault, shares)
 (TLS, the domain mappings,     │                          ├──► Cloud SQL (Postgres)   rows: accounts, sessions, limits
  spreads requests over         └──► Cloud Run: spine-relay ┤──► Cloud Storage bucket   sealed bytes: vault objects, shares
  the instances)                          │                │
                                          └──► Vertex AI (eu endpoint), as the relay's own service account
 Cloud Scheduler (hourly) ──► Cloud Run job: spine-jobs ──┘            (ended shares, reminders, ended sign-ins)
```

## What the server does so that it can run this way

Each of these but the last is a setting, off by default, so a machine with Caddy or nginx and a disk is unchanged. The last, `/healthz` and `SIGTERM`, is always on and changes nothing for such a machine.

| Setting | What it changes | Why an instance has to |
|---|---|---|
| `SPINE_SERVER_HEADERS=on` | The server sets the content security policy, HSTS, `X-Frame-Options`, `nosniff`, the referrer and permissions policies, the no-store on `/share/`, and refuses dot-files. | Here no proxy of ours is in front to do it. |
| `SPINE_TRUSTED_HOPS=1` | Takes the client's address from `X-Forwarded-For` by depth: Cloud Run's front end appends the address it saw, so what a client wrote earlier is ignored. The server accepts it without `SPINE_EDGE_SECRET` only when `K_SERVICE` is set, which Cloud Run does, and the count is 1; behind a load balancer it is 2 and the secret is required ([the other way](#the-other-way-a-load-balancer-in-front), **S-68**). | The platform's front end has no address to name in `SPINE_TRUSTED_PROXIES`, and without this every visitor would be one address with one rate limit (SECURITY.md **S-31**). |
| `SPINE_LIMITS=store` | Every limit (sign-in, sign-up, recovery, shares, the per-address ones) is counted in the database, one count for all instances. | Counted in each instance, a limit that guards a password is N times weaker with N instances (**S-66**). |
| `SPINE_JOBS=external` | The server starts no timer; `node dist/jobs.js` does the hourly work once, from a job, which includes refreshing the country file in the bucket. | An instance that scales to nothing, or is not given the processor between requests, does not keep time. Every pass is safe to run twice at once. |
| `SPINE_STORE=postgres`, `SPINE_OBJECTS=gcs` | The rows are in Postgres and the bytes in a bucket; with both, the process writes no file, closes no directory and mirrors no backup (`local-files.ts`, held by a test). | State on an instance's disk is state a replacement does not have. |
| `GET /healthz` and `SIGTERM` | The server answers the platform's checks only after its database is open, and on `SIGTERM` finishes the requests in flight before it ends (the relay does the same). | A rollout moves traffic only to instances that are up, and takes none from a request half done. |

## Before you start

A Google Cloud project with billing, `gcloud` signed in, and a domain whose records you can set. Set once: `PROJECT_ID`, `REGION=europe-west4`, and the name `INSTANCE` for the database. Every resource goes in an EU region, so the data and the model calls stay in the EU.

## Steps

1. **The services, and a place for the images.**

   ```bash
   gcloud config set project $PROJECT_ID
   gcloud services enable run.googleapis.com sqladmin.googleapis.com secretmanager.googleapis.com artifactregistry.googleapis.com \
     cloudscheduler.googleapis.com compute.googleapis.com aiplatform.googleapis.com cloudbuild.googleapis.com
   gcloud artifacts repositories create spine --repository-format=docker --location=$REGION
   ```

2. **The images,** from a checkout, tagged with the commit they were built from.

   ```bash
   TAG=$(git rev-parse --short HEAD)
   gcloud builds submit --region=$REGION --config=deploy/cloud-run/cloudbuild.yaml \
     --substitutions=_TAG=$TAG,_COMMIT=$(git rev-parse HEAD) .
   ```

   Or from any machine with Docker, to any registry: `./scripts/publish-images.sh $REGION-docker.pkg.dev/$PROJECT_ID/spine $TAG` (`PLATFORMS=linux/amd64,linux/arm64` adds the Pi's architecture). Cloud Run runs `linux/amd64`, so an image built on an Apple-silicon machine without `--platform` will not start there.

   **If you do not build in Cloud Build,** take its roles away from the default build accounts. `storage.objectViewer` and `cloudbuild.builds.builder` hold for the whole project, so they let any build read, and the second also delete, what is in the bucket of sealed bytes (step 4). A role an account does not have is answered with an error that can be ignored.

   ```bash
   NUMBER=$(gcloud projects describe $PROJECT_ID --format='value(projectNumber)')
   for account in $NUMBER@cloudbuild.gserviceaccount.com $NUMBER-compute@developer.gserviceaccount.com; do
     for role in roles/storage.objectViewer roles/cloudbuild.builds.builder; do
       gcloud projects remove-iam-policy-binding $PROJECT_ID --member=serviceAccount:$account --role=$role
     done
   done
   ```

   A tagged release also publishes both images, signed, to `ghcr.io` ([verify-build.md](verify-build.md#official-images)); Cloud Run cannot pull from there directly, so use an Artifact Registry remote repository for `ghcr.io`, or the copy this step makes.

3. **The database.** Postgres, in a high-availability configuration with automated backups and point-in-time recovery (the backup of the rows: `backup.ts` makes none for Postgres), in the same region. Spine's own tables are made on the first start and added to by later ones.

   ```bash
   gcloud sql instances create $INSTANCE --database-version=POSTGRES_16 --region=$REGION --availability-type=REGIONAL \
     --tier=db-custom-2-7680 --storage-auto-increase --backup-start-time=02:00 --enable-point-in-time-recovery \
     --deletion-protection --edition=ENTERPRISE
   gcloud sql databases create spine --instance=$INSTANCE
   gcloud sql users create spine --instance=$INSTANCE --password="$(openssl rand -hex 24)"
   ```

   Keep that password for the next step and nowhere else; it is hex so that it can stand in an address as it is. **Connections:** every instance holds up to `SPINE_DATABASE_POOL` (the files set 4 for the server and 3 for the relay) and Cloud Run adds instances as load rises, so the instance count times the pool, with the relay's and the job's, must stay under what the database allows (`SHOW max_connections`, and keep a fifth free for you). The files' `maxScale: 40` at those pools is about 280. To go higher, put Cloud SQL's managed connection pooling, or PgBouncer, between them and the database, and raise `maxScale` with it.

   **A backup you make by hand must be deleted within seven days.** Unlike the automated ones it never expires, and the privacy notice promises that a deleted account is gone from the backups within days. `gcloud sql backups list --instance=$INSTANCE --filter="type=ON_DEMAND"` lists them; `gcloud sql backups delete ID --instance=$INSTANCE` deletes one.

4. **The bucket for the sealed bytes,** as in [deployment-gcp.md](deployment-gcp.md#where-the-sealed-bytes-go-cloud-run-and-other-hosts-with-no-disk): an EU location, uniform bucket-level access, public access prevented, soft delete at seven days (that is its backup) and versioning off.

   ```bash
   gcloud storage buckets create gs://$BUCKET --location=eu --uniform-bucket-level-access --public-access-prevention
   gcloud storage buckets update gs://$BUCKET --no-versioning --soft-delete-duration=7d
   ```

5. **Two service accounts.** The app's may use the bucket, the database and its secrets; the relay's may call Vertex, the database and its secrets, and cannot touch the bucket. That is the separation **M-35** describes, which a machine with one identity cannot have (**S-65**). The database keeps them apart too: the relay signs in to it with a login of its own (the next step), which reads which plan an account has and counts what is used, and can read nothing of how people sign in and change no account (**S-143**).

   ```bash
   for sa in spine-app spine-relay; do gcloud iam service-accounts create $sa; done
   APP=spine-app@$PROJECT_ID.iam.gserviceaccount.com; RELAY=spine-relay@$PROJECT_ID.iam.gserviceaccount.com
   gcloud storage buckets add-iam-policy-binding gs://$BUCKET --member=serviceAccount:$APP --role=roles/storage.objectAdmin
   for member in $APP $RELAY; do
     gcloud projects add-iam-policy-binding $PROJECT_ID --member=serviceAccount:$member --role=roles/cloudsql.client
   done
   gcloud projects add-iam-policy-binding $PROJECT_ID --member=serviceAccount:$RELAY --role=roles/aiplatform.user
   ```

6. **The secrets,** in Secret Manager, each readable by the account that needs it. The database address is `postgres://spine:PASSWORD@/spine?host=/cloudsql/PROJECT_ID:europe-west4:INSTANCE` (the socket Cloud Run mounts, encrypted by the connector).

   ```bash
   mk() { printf %s "$2" | gcloud secrets create "$1" --data-file=-; }
   mk spine-session-secret "$(openssl rand -base64 48)"
   mk spine-relay-secret "$(openssl rand -base64 48)"
   mk spine-database-url "postgres://spine:PASSWORD@/spine?host=/cloudsql/$PROJECT_ID:$REGION:$INSTANCE"
   RELAY_DB=$(openssl rand -hex 24)
   mk spine-relay-database-url "postgres://spine_relay:$RELAY_DB@/spine?host=/cloudsql/$PROJECT_ID:$REGION:$INSTANCE"
   mk spine-brevo-key "..."                       # the mail provider's API key
   gcloud secrets create spine-fair-use --data-file=fair-use.json   # the hidden ceilings (docs/billing.md); an empty {} to use the built-in ones. An administrator can change any of them later on the admin page (/admin), which needs no new version of this secret
   for s in spine-session-secret spine-database-url spine-brevo-key spine-fair-use; do
     gcloud secrets add-iam-policy-binding $s --member=serviceAccount:$APP --role=roles/secretmanager.secretAccessor
   done
   for s in spine-relay-secret spine-relay-database-url; do
     gcloud secrets add-iam-policy-binding $s --member=serviceAccount:$RELAY --role=roles/secretmanager.secretAccessor
   done
   gcloud secrets add-iam-policy-binding spine-relay-secret --member=serviceAccount:$APP --role=roles/secretmanager.secretAccessor
   ```

   The relay's login is made in the database once, with the password just put in its secret, from a checkout whose settings name the database through the Cloud SQL Auth Proxy (as for the operator's commands, at the end of step 10): `printf %s "$RELAY_DB" | npm run cli -w spine-server -- relay-login`. Do not make it with `gcloud sql users create`, which gives a login the rights to make others. What it may do is given again each time the server starts (`core/src/store/postgres/relay-role.ts`), so deploy the app before the relay. Running the command again with another password changes it.

   The relay's key for the receipts of translations (SECURITY.md **M-56**), so a translation a share's reader caused is kept: its private half is a secret of the relay's, its public half a plain setting of the app's. Make the pair with `npm run cli -w spine-server -- receipt-key` on any machine, then uncomment the two lines that name them in `relay.service.yaml` and `app.service.yaml`:

   ```bash
   mk spine-relay-receipt-key "<the SPINE_RELAY_RECEIPT_KEY value>"
   gcloud secrets add-iam-policy-binding spine-relay-receipt-key --member=serviceAccount:$RELAY --role=roles/secretmanager.secretAccessor
   ```

   The relay gets none of the server's secrets (`SESSION_SECRET`, the mail key, the payment keys): a test fails if its files name one (**S-62**).

7. **Fill in the files and deploy.** `scripts/deploy-cloud-run.mjs` does it the same way each time: it fills the placeholders from `deploy/cloud-run/values.env` (`PROJECT_ID`, `INSTANCE`, `BUCKET`, and `REGION` and `DOMAIN` if they differ), adds the settings you keep outside the repository from `deploy/cloud-run/overlay.app.env`, `overlay.relay.env` and `overlay.jobs.env` (`NAME=value`, or `NAME=secret:name` for a Secret Manager secret; `node scripts/deploy-cloud-run.mjs capture` writes them from a service that already runs), and prints what would change against what runs now. `--apply` deploys, and a setting that runs and would be lost is refused unless `--allow-removal` says so. All three files are ignored by git. The same by hand: in `deploy/cloud-run/` replace `PROJECT_ID`, `INSTANCE`, `TAG`, `BUCKET` and `CHANGE`, and the domain if it is not `spinevault.eu`; then:

   ```bash
   gcloud run services replace deploy/cloud-run/app.service.yaml --region=$REGION
   gcloud run services replace deploy/cloud-run/relay.service.yaml --region=$REGION
   gcloud run jobs replace deploy/cloud-run/jobs.job.yaml --region=$REGION
   ```

   **If you sell plans** (docs/billing.md), uncomment and fill in the Stripe block of `app.service.yaml`, and the same three lines (`SPINE_BILLING`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`) in `jobs.job.yaml`, and `SPINE_BILLING: "on"` in `relay.service.yaml`. The job asks Stripe of a purchase or a renewal whose message did not arrive, and mails before a trial or a plan ends, so it needs Stripe's settings as the app does (without them that pass fails with `SPINE_BILLING=on needs STRIPE_SECRET_KEY`, and the run is marked failed); the relay only applies the plans and needs none. Put `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` in Secret Manager like the others, as `spine-stripe-secret-key` and `spine-stripe-webhook-secret`, readable by the app's account (the job runs as it too); the relay never gets them. No price is a setting: the prices are set on the admin page's catalog and sent to Stripe from there ([billing.md](billing.md)), and the amounts a person sees are read from Stripe, so a catalog with nothing sent shows no price. The founding price stops being offered by itself once 500 places are held. Stripe's webhook endpoint is `https://<your domain>/api/billing/webhook`.

   **The operator's page.** Set `SPINE_ADMIN_EMAILS` in `app.service.yaml`, then sign in at `https://<your domain>/admin`. The page is not linked from anywhere. There an administrator sets the targets, the monthly AI budget, the reminder interval and the hidden ceilings; they are kept in the database, so a change needs no new revision and every instance has it within half a minute. The secret `spine-fair-use` stays the starting point for the ceilings.

   A service made from a file is private: Google's front end answers 403 until its invoker role is given to everyone. Do it for both when you are ready for the site to be reachable (the app's own sign-in, limits and sealing are what protect it from there, not the front end), and not before, since until then you can still test each with your own token (`curl -H "Authorization: Bearer $(gcloud auth print-identity-token)" https://SERVICE-URL/`):

   ```bash
   for s in spine spine-relay; do gcloud run services add-iam-policy-binding $s --region=$REGION --member=allUsers --role=roles/run.invoker; done
   ```

   Both services take traffic from the internet through Cloud Run's own front end (`ingress: all`), which a domain mapping needs. That is what makes one hop safe: the container's port is reachable only through Google's front end, which writes the last entry of `X-Forwarded-For`, so nothing can reach it with a header of its own. The `run.app` addresses stay public too; the server tells search engines they are copies of the real site (`seo.ts`).

8. **The hourly job.** Cloud Scheduler starts it with an identity that may run it and nothing else.

   ```bash
   gcloud iam service-accounts create spine-scheduler
   gcloud run jobs add-iam-policy-binding spine-jobs --region=$REGION --member=serviceAccount:spine-scheduler@$PROJECT_ID.iam.gserviceaccount.com --role=roles/run.invoker
   gcloud scheduler jobs create http spine-jobs --location=$REGION --schedule="7 * * * *" --http-method=POST \
     --uri="https://$REGION-run.googleapis.com/apis/run.googleapis.com/v1/namespaces/$PROJECT_ID/jobs/spine-jobs:run" \
     --oauth-service-account-email=spine-scheduler@$PROJECT_ID.iam.gserviceaccount.com
   ```

9. **How traffic reaches the services.** There are two ways, and the other steps are the same for both. A **domain mapping** on each service costs nothing and has no parts of its own; this step describes it. A **load balancer** in front adds a cache for the built files, Cloud Armor and a closed ingress, for a fixed monthly cost and more to set up; it is described [after the steps](#the-other-way-a-load-balancer-in-front). With a mapping, verify the domain with Google once (`gcloud domains verify spinevault.eu`), then map each name to its service and read the records the mapping asks for:

   ```bash
   gcloud beta run domain-mappings create --service=spine --domain=spinevault.eu --region=$REGION
   gcloud beta run domain-mappings create --service=spine-relay --domain=relay.spinevault.eu --region=$REGION
   gcloud beta run domain-mappings describe --domain=spinevault.eu --region=$REGION
   ```

   Set those records (A and AAAA for the bare name, a CNAME for the relay's) at the registrar. Google issues the certificates when they resolve, which can take a while. Domain mappings are available in some regions only (check `europe-west4` on Cloud Run's locations page), and Google describes them as a preview with more latency from some places than a load balancer.

10. **Check it.**

    ```bash
    curl -sI https://spinevault.eu/ | grep -iE 'content-security-policy|strict-transport|x-frame'
    gcloud run jobs execute spine-jobs --region=$REGION --wait
    gcloud run jobs executions list --job=spine-jobs --region=$REGION --limit=1
    gcloud run services logs read spine-relay --region=$REGION --limit=20 | grep 'relay ready'
    ```

    The headers must be there, the job's last execution must have succeeded, and the relay's `relay ready` line must name `aiplatform.eu.rep.googleapis.com`. `/healthz` is not among these: the server and the relay answer it to Cloud Run's own probes, inside, but on the public address the path is Cloud Run's own and does not reach the app, so `scripts/deploy-cloud-run.mjs` checks the front page instead.

    **Confirm the client's address, once.** Make a request from your own connection and read its `remoteAddress` in the server's request log (`gcloud run services logs read spine --region=$REGION --limit=20`). It must be yours. If it is Google's, the hop count is too small (every visitor would be one address with one limit); raise it by one and look again. Never go past the number that shows your own address, because a count that is too large believes an entry the client wrote. Then send the same request with an `X-Forwarded-For` of your own making: the address in the log must still be yours, not the one you wrote.

    **Search.** The server answers `/robots.txt` and `/sitemap.xml` from `SPINE_DOMAIN`, and each public page (the front page, how it works, protection, encryption, security checks, families, doctors, how to check it, the legal texts, and the prices where there are plans) has its own title and description in the build. Anything served at another address, such as the services' `run.app` names, is marked `noindex` with a canonical link to your own name, and a screen behind a sign-in is `noindex` too. To be found, add the site to Google Search Console (verify the domain with a DNS record), submit `https://spinevault.eu/sitemap.xml`, and read what it reports. Nothing in the hosting changes what is ranked: that is the pages' content and how many sites link to them.

    **The first account.** With `SPINE_REGISTRATION=open`, sign up on the site; the people in `SPINE_ADMIN_EMAILS` can approve others, and use `/admin`. The operator's commands (`list-users`, `approve-user`, `delete-user`, [CLAUDE.md](../CLAUDE.md)) run from a checkout with the server's settings and the database reached through the Cloud SQL Auth Proxy (`cloud-sql-proxy PROJECT_ID:$REGION:$INSTANCE --port 5432`, and `SPINE_STORE=postgres SPINE_DATABASE_URL=postgres://spine:PASSWORD@127.0.0.1:5432/spine`).

## Updating with no downtime

A deploy makes a new revision; the old one keeps serving until the new one is up, and the traffic moves.

```bash
gcloud run services replace deploy/cloud-run/app.service.yaml --region=$REGION   # with the new TAG in it: all the traffic moves once the revision is up
```

To try it before anyone is on it, deploy the image with `gcloud run deploy spine --image=... --no-traffic --tag=next --region=$REGION` (the rest of the configuration is kept, and Cloud Run gives the revision an address of its own), look at it, then move the traffic in steps: `gcloud run services update-traffic spine --to-tags=next=10`, then 50, then `--to-latest`. A bad one is undone by moving the traffic back to the previous revision, which is still there. What keeps it from being felt:

- **Instances are never none** (`minScale: 2`), and a new one takes no traffic until `/healthz` answers, which is after its database is open.
- **A stopping instance finishes what it is doing** (`SIGTERM`, above), up to the seconds Cloud Run allows; a model call that is longer than that is cut and the device tries again.
- **Two versions run at once during a rollout, so a change to the database must work for both.** Spine's tables are made when an instance starts (`CREATE TABLE IF NOT EXISTS`, under a lock so instances starting together do not collide) and a column is added with a default. That is the only kind of change a rollout can carry: a new table, or a new column with a default, in one release. Renaming or removing something takes two: the first stops using it, the second removes it once no revision of the first is left. A change that cannot be made that way (CLAUDE.md: "a schema change other than a new defaulted column needs an empty database") is not made while a database holds accounts, and is a project of its own with a migration.
- **The relay is updated the same way,** on its own schedule: the two share only the database and the secret.

## From one account to a million

What grows by itself, and what you grow.

- **The services** add instances as requests arrive, up to `maxScale`, and Cloud Run's front end spreads the requests over them. Set `maxScale` as a cost ceiling too: with no filter in front, a flood would otherwise scale you up and bill you. An instance holds nothing, so adding one is free of risk.
- **The bucket** has no size to plan for.
- **The database is the one thing that is a number.** Every request that signs someone in or touches an account reads or writes it; the limited ones (sign-in, sign-up, shares) also write a row to count. Raise its machine size with the load (Cloud SQL resizes with a short failover, which the high-availability pair makes brief), watch its CPU, connections and storage, and pool its connections when `maxScale` times the pool passes what it allows (step 3). Past a size one primary does not suit, the reads that are only reads (the legal texts, a share's metadata) are the ones to move to a replica; there is no code for it yet, and no sign that it is the first thing to be needed.
- **The hourly job** does one pass over what has ended and is safe to run twice at once. Its file allows ten minutes: raise `timeoutSeconds` if the first pass after a long stop runs over.
- **Model cost** is the relay's and the provider's, bounded per account by the plan, the daily allowance and the hidden ceilings ([relay.md](relay.md), [billing.md](billing.md)); Vertex's own quotas bound it from outside. Raise them with Google before a launch, not after.
- **Mail** is Brevo's: its plan's sending limit, and the app's own caps (`SPINE_MAIL_MAX_PER_HOUR`, `SPINE_SIGNUPS_MAX_PER_HOUR`), which are counted for all instances together.

Every size above is arithmetic with a limit named in step 3 and in the files; measure with real traffic before relying on one.

## What this setup gives up

- **The country of a share's opener** comes from a file in the bucket that the hourly job refreshes once a day from a public download (`SPINE_GEOIP_URL`); if the download fails the older file stays, and until the first one arrives countries are unknown.
- **A limited request costs a write.** Sign-in is the one that matters, and it is already a password hash.
- **The reads a sealed object makes at once** (`SPINE_MAX_CONCURRENT_READS`) are counted in each instance, not across them: they bound what one instance spends (its connections, its disk) on one source, and `maxScale` bounds how many instances there are. With `SPINE_LIMITS=store` the hourly bytes of a share and of a clinic's records, a clinic app's calls to an inbox, a clinic's sessions and an upload's pieces are counted in the database, for every instance together.
- **Opening registration** is its own step, with its own list of what is missing and what each part would cost: [open-registration.md](open-registration.md).
- **With domain mappings, no cache and no flood filter in front.** The built files come from your instances (the browser keeps them, they are marked immutable), and the app's own limits and `maxScale` are the only brakes. The `run.app` addresses are public. A load balancer adds a cache and Cloud Armor, and closes them.
- **Three Google-side behaviours are the platform's and not this repository's:** the size of a request it accepts (32 MiB with an HTTP/1 server, which Spine's is: the device saves a file larger than 16 MiB in pieces, each a request of its own, and `app.service.yaml` sets `SPINE_VAULT_MAX_OBJECT_MB` and `SPINE_SHARE_MAX_MB` to 30 so that one object or one part of a share's copy over the limit is refused by Spine with a reason, not by the platform), the time it gives an instance to stop, and, with domain mappings, their own behaviour (Google describes them as a preview).

## The other way: a load balancer in front

Instead of the domain mappings of step 9, put a global external Application Load Balancer in front of both services, for a cache of the built files, Cloud Armor against floods, a closed ingress and a front door that is not a preview. It has a serverless network endpoint group for each service, one URL map (`spinevault.eu` to the app, `relay.spinevault.eu` to the relay), a Google-managed certificate for both names and a redirect from port 80. The code is the same; the settings differ as follows.

- Turn Cloud CDN on for the app's backend with the cache mode that follows the origin's headers (`USE_ORIGIN_HEADERS`): the built files, marked `public, max-age=31536000, immutable`, are then kept, and so, for as long as their own header says, are the few answers the server marks `public`: `/api/pricing` (a minute), a legal text (five minutes), `/robots.txt`, `/sitemap.xml`, the trust anchors and `/.well-known/security.txt` (an hour). An account's answers and a share are never cached. Put Cloud Armor on both backends. Raise the balancer's timeout for the relay's backend to the service's 300 seconds.
- Set `ingress: internal-and-cloud-load-balancing` on both services, so that the balancer is the only way in, and `SPINE_TRUSTED_HOPS=2` on the app (the balancer's own address is the last entry).
- Make the balancer prove it: create a secret (`openssl rand -base64 48`) as `spine-edge-secret`, let the app's service account read it, name it as `SPINE_EDGE_SECRET` in `app.service.yaml`, and add it to the app's backend as a request header, `gcloud compute backend-services update BACKEND --global --custom-request-header="X-Spine-Edge:SECRET"`. A request without it has its forwarding headers dropped before anything reads an address (**S-68**), and the server refuses to start with two hops and no secret. Then send a request with an `X-Spine-Edge` and an `X-Forwarded-For` of your own making: the address in the log must still be yours.
- Point the DNS records at the balancer's address and make no domain mappings.
