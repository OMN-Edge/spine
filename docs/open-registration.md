# Opening registration

What protects a Spine that anyone can sign up to, what does not yet, what each missing protection would take and cost, and what to do first. It is written for the Cloud Run deployment of [deploy-cloud-run.md](deploy-cloud-run.md); the limits it names are in [configuration.md](configuration.md) and the attacks they answer in [SECURITY.md](../SECURITY.md). Nothing here has been load-tested: the numbers are arithmetic from the settings, and the first real traffic is the test.

## Where it stands

`SPINE_REGISTRATION` is `approval` on the running service: anyone can ask for an account, and nothing is spent on an account until the operator approves it (`approve-user` in the CLI). That is the strongest protection an instance has and it costs nothing. The deployment template says `open`, and the operator's own settings file, which is not in the repository, overrides it, so changing to open is a deliberate edit and a deploy, never an accident.

Everything below is for the day that changes. None of it is needed while sign-ups wait for approval, except the free steps at the end.

## What already protects an open instance

- **Per source and per address limits** on sign-up, verification, forgot and reset, counted in the accounts database so every instance shares the count (`SPINE_LIMITS=store`). Each sign-up also costs an Argon2id hash. SECURITY.md S-31 and S-51.
- **Caps for the whole instance**, reached after the per-source limit: new sign-ups an hour (`SPINE_SIGNUPS_MAX_PER_HOUR`) and mail an hour to addresses that are not accounts (`SPINE_MAIL_MAX_PER_HOUR`). The code's defaults are 60 and 120, for a small host. The Cloud Run template sets 200 and 400: each sign-up sends a verification mail, and the mail cap leaves room for resends and resets. The mail provider's own plan limit is the real ceiling, and it must be read from the provider (see below).
- **Accounts whose address was never confirmed end after a week**, so a flood does not fill the table for good.
- **A monthly ceiling on what the whole instance may spend on AI** (`SPINE_AI_CEILING_EUR`, unset means no ceiling): with plans on (`SPINE_BILLING=on`; with plans off nothing is counted and the ceiling never stops anything), each call adds its estimated cost to one count for the instance, and when the month's count reaches the ceiling new sign-ups answer 503 `signups_paused` until the month turns or the ceiling is raised. Accounts that already exist keep working within their own plan, so nobody who pays is cut off. The sum is an estimate by the token, the same one the budget alert uses, and the budget alert on the admin page (at half, four fifths and all of the monthly budget) stays a warning only.
- **Each account is bounded by its plan:** a trial has fixed totals, a plan has page allowances, and hidden fair-use ceilings stop the rest. The worst case of a flood is therefore the number of new accounts times a trial, which is what the sign-up cap and the ceiling bound.
- **`maxScale` bounds compute spend.** With no filter in front, a flood would otherwise scale the service up and bill for it.
- **Strangers on a share link** have a read budget in bytes an hour and a few reads open at once (S-57, S-58).

## What an open instance still lacks

| Gap | What it would take | Extra cost |
|---|---|---|
| A flood filter in front of the services | A global external Application Load Balancer with Cloud Armor (rate limits per address, bot rules) and a closed ingress: [the load balancer section of the Cloud Run guide](deploy-cloud-run.md#the-other-way-a-load-balancer-in-front). `SPINE_TRUSTED_HOPS=2` and `SPINE_EDGE_SECRET` make the app believe the balancer's address. | Recurring: the balancer's forwarding rule and traffic, and Cloud Armor's policy and requests. Google's price list has the figures. This is why it is not there. |
| Bots that sign up to collect trials | A proof that a person is there (see the next section), or approval, or a smaller trial. | A hosted captcha is free to use but puts a third party on the sign-up page; approval costs the operator's time. |
| The database running out of connections | Each instance opens up to `SPINE_DATABASE_POOL` connections. The template sets 4 for the app and 3 for the relay, and Cloud Run may run `maxScale` (40) instances of each, so the worst case is about 280, against whatever the database allows (read it with `SHOW max_connections`; the guide makes a `db-custom-2-7680`). A bigger tier or a pooler raises the limit. | A bigger tier is a recurring cost. **A free step:** if 280 is over the limit, lower `maxScale` or the pool until `pool × maxScale`, the app's and the relay's together, is under it. That caps how far a flood can scale, which is also what it costs. |
| No failover for the database | A high-availability instance, which doubles its price. | Recurring. Until there are users to protect, a daily backup is what there is. |
| Mail beyond the provider's plan | Read the provider's sending limit for the plan in use. A free plan has a small daily limit, far below the caps above, and mail past it is dropped by the provider, so people cannot confirm their address. Keep `SPINE_MAIL_MAX_PER_HOUR` within it, or move to a plan that allows more. | A plan upgrade is recurring. |
| No ceiling on all accounts' storage | Every account has its plan's limit, and nothing bounds the total (SECURITY.md S-28); a bucket has no free-space reserve to stop it. A budget alert in Google Cloud billing says when the bill moves; a lifecycle rule can remove abandoned objects. | The alert is free. |
| No real measurement | A load test of sign-up, sign-in and a large read against a copy of the service, and a look at the numbers the admin page already shows. | The time, and a day of a copy's compute. |

## Captcha, and how others protect themselves

Spine has none. Other privacy-minded services do not rely on one thing:

- **Bitwarden** shows an hCaptcha after nine consecutive failed logins (its [community announcement](https://community.bitwarden.com/t/captcha-after-x-attempts/13811)), and its server code marks the anonymous registration and the login as captcha-protected ([its contributor notes](https://contributing.bitwarden.com/architecture/deep-dives/captchas)). The captcha is a hosted third-party one, and users report it as a nuisance.
- **Tuta** built its own captcha, which asks for the time shown on a clock, so as to keep Google out of it. It also says it checks free sign-ups by hand, which can take up to 48 hours, and that this keeps abuse low without asking for a phone number ([its free-account page](https://tutanota.com/support/free), self-reported).
- **Proton** chooses a captcha, an email code or an SMS at sign-up, depending on how the request looks, and makes repeated attempts harder ([its human verification page](https://protonmail.com/support/knowledge-base/human-verification/)).

What they share is that the sign-up costs an attacker something (a captcha, a code, a wait, a person's review), and that logins are protected apart from sign-ups. Spine's equivalents today are the verification mail, the per-source limits, the hash, the cap and, while it is on, approval.

A captcha is the last thing to add, not the first. If abuse appears after opening, the order is: the caps and the ceiling above, then a smaller trial for accounts that are not yet verified or paid, then a captcha that does not call a third party (a proof of work such as Altcha, not evaluated here) or a privacy-friendlier hosted one such as Cloudflare Turnstile, each of which needs an entry in the privacy notice and a new version of it.

## Before registration is opened

1. Read the mail provider's limit for the plan in use and set `SPINE_MAIL_MAX_PER_HOUR` and `SPINE_SIGNUPS_MAX_PER_HOUR` inside it.
2. Set `SPINE_AI_CEILING_EUR` to the most the instance may spend on AI in a month, and the budget alert on the admin page lower than it, so the warning comes before the stop.
3. Set a budget alert in Google Cloud billing, and a quota alert for the model provider.
4. Compare the database's connection limit with `pool × maxScale`, the app's and the relay's together, and lower `maxScale` or the pool if it is over.
5. Run the checks and a sign-up, sign-in and large read against a copy of the service.
6. Change `SPINE_REGISTRATION` in the operator's settings, deploy with the script, and watch the admin page (sign-ups, the estimated AI cost) for the first days.

## Steps that cost nothing and can be taken now

The budget alert in Google Cloud billing, a `maxScale` and pool that fit the database, the ceiling set to a number the operator is comfortable with, and keeping registration on approval until the list above is done.
