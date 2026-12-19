# Releasing

1.0.0 was the first production release, a public preview; what the numbers mean is at the top of [CHANGELOG.md](../CHANGELOG.md). A version is a git tag `vX.Y.Z` that matches `version` in `web/package.json` (the root and the other workspaces carry the same number). The release workflow refuses a tag that does not match, and a tag on a commit that is not in `main`.

## The branches

- **`main`** is what is released: each release is a tag on it, the public service runs it, and nothing is committed on it directly.
- **`develop`** is where finished work gathers between releases, and what the test machine runs (the Raspberry Pi, with test payments). CI runs on every push to it.
- **A feature** is a branch from `develop` (`feature/<name>`), merged back into it by pull request with a merge commit, so each of its commits stays.
- **A release** is a pull request from `develop` into `main`, then the tag (below).
- **An urgent fix** to what is released is a branch from `main` (`fix/<name>`), merged into `main` by pull request and then into `develop`, so the next release keeps it.

## Following a branch

A test machine can keep itself on `develop` (or any branch): `sudo ./install.sh -u` on it installs `spine-update.timer`, which runs `scripts/follow-branch.sh` five minutes after boot and then five minutes after each run ends. When the branch has a new commit and every CI workflow on that commit passed (read from GitHub's public API: the repository must be public, and nothing on the machine holds a GitHub credential), it builds the commit in a folder beside the checkout (`<checkout>.next`), so a build that fails changes nothing. Then it runs the backup, keeps what runs in `<checkout>.previous`, stops `spine-web` and `spine-relay`, moves the checkout to the commit (detached), puts the new build in place and starts them. If the server does not answer `/healthz` within two minutes, the previous build comes back. A commit whose CI has not passed waits (a workflow run again and passing is enough); one whose build failed three times, or whose server did not start, is not tried again, and the next commit is. Merging into `develop` is then the deploy to that machine.

- Its first run starts at once and deploys the branch as it is, whatever the checkout was on. What it did: `journalctl -u spine-update`. Which branch: `SPINE_UPDATE_BRANCH` in `.env` when `-u` ran (default `develop`).
- Root runs a copy of the script in `/usr/local/lib/spine`, never the checkout's. As root it writes its state (the lock, the commit it deployed, the ones it refused or failed to build) in `/var/lib/spine-update`, removes and makes again `<checkout>.next` when it holds no build, and makes `<checkout>.previous`, both owned by the checkout's owner; asks GitHub with `curl` how CI went (and reads the answer with `node`); starts `spine-backup.service`; stops and starts `spine-web` and `spine-relay`; and asks `/healthz` with `curl`. git, npm, the build and every file copied into the checkout or `.previous` run as the checkout's owner. After the script itself changes, run `sudo ./install.sh -u` again (the journal says when the two differ).
- A checkout with local changes to tracked files is left alone, with a line in the journal, until they are committed or undone.
- To stop it: `sudo systemctl disable --now spine-update.timer`.
- It never touches `.env`, `relay.env`, the data or the backups. A change that needs an empty database (a schema change that is not a new column with a default) usually fails to start (`refuseOutdatedDatabase` refuses the four old shapes it knows, and a schema that names a column an old table lacks stops with an error), goes back, and waits for a person; one that starts and fails later is not caught, and the backup made just before it is there either way.
- It is not part of `-a`: a production host runs releases ([Cut a release](#cut-a-release)).

## Before a release: the security review

No release is cut until what changed since the last one has been through the security review. Automated checks run on every change (CI: the tests, the dependency audit, gitleaks, semgrep, the three real-browser checks, the reproducible build); this is the part a person does, with the method of [threats.md](threats.md):

1. **What changed.** `git diff <last tag>..HEAD`: the routes, settings, tables, dependencies and paths out of the host it adds or changes.
2. **The threat model.** A change that adds something to protect, someone who might attack it, or a place where data crosses from one party to another is added to the trust boundaries in [SECURITY.md](../SECURITY.md) and to [threats.md](threats.md).
3. **The areas it touches**, each checked against the enforcement checklist at the end of SECURITY.md and the matching chapter of OWASP ASVS 5.0 (and the OWASP Top 10 for LLM Applications for a change to the assistant or a prompt), with a verdict written down for each.
4. **What it finds** is fixed before the release, with a test that fails without the fix, or entered in SECURITY.md's known gaps with the reason it can wait.
5. **What it asks** the owner (a product decision, a trade-off, a gap to accept) is asked before the pull request into `main`, and the answer is built, reviewed and checked in this release. Nothing is tagged or deployed while a question or a finding of the review is open; only the owner moves one to a later release, by name. A change that would break an app built on Spine is said then too, so the owner decides whether the release waits for it.
6. **The documents** the change touches (SECURITY.md, ARCHITECTURE.md, threats.md, the legal texts, the screens) are read against the code for what the change made untrue.
7. **After deploying**, `./scripts/host-report.sh` on the host and `./scripts/host-report.sh outside <domain>` from elsewhere, read against the previous run.

The release's lines in `CHANGELOG.md` say it was reviewed and which areas the review covered.

## Cut a release

1. On a branch from `develop`: `npm version <X.Y.Z> --workspaces --include-workspace-root --no-git-tag-version`, move the `Unreleased` lines of `CHANGELOG.md` under the new version (`node scripts/changelog-ready.mjs` says whether it is done; the release workflows refuse the tag otherwise), and commit. Merge it into `develop`, then `develop` into `main`, each by pull request with the checks green.
2. Tag that commit on `main` and push the tag: `git tag vX.Y.Z && git push origin vX.Y.Z`. Nothing else triggers a release.
3. `.github/workflows/release.yml` runs every check, builds the web app from the tagged commit, attests `hashes.txt` and the build, and publishes a GitHub Release (a pre-release for `v0.*`) with both files. To attest is to sign a statement that these files were built from this commit by this workflow. `.github/workflows/images.yml` runs on the same tag and publishes the container images ([verify-build.md](verify-build.md#official-images)).
4. Deploy it: `git checkout vX.Y.Z && ./install.sh -b && sudo systemctl restart spine-web`, then `./scripts/deploy-check.sh vX.Y.Z`, which checks the release's attestation and that the build here is the same list ([verify-build.md](verify-build.md)).

The first time you release from a repository, release a candidate first, such as `X.Y.Z-rc.1` (a version with a `-` is always a pre-release): a failed first run of the release workflow then costs nothing.

## A personal deploy

Build and restart as above, from any commit. The page's footer and `/trust` show the commit, with `-dirty` if the tree had uncommitted changes, so a deploy that is not a release says so.
