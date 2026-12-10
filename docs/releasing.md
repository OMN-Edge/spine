# Releasing

1.0.0 was the first production release, a public preview; what the numbers mean is at the top of [CHANGELOG.md](../CHANGELOG.md). A version is a git tag `vX.Y.Z` that matches `version` in `web/package.json` (the root and the other workspaces carry the same number). The release workflow refuses a tag that does not match, and a tag on a commit that is not in `main`.

## The branches

- **`main`** is what is released: each release is a tag on it, the public service runs it, and nothing is committed on it directly.
- **`develop`** is where finished work gathers between releases, and what the test machine runs (the Raspberry Pi, with test payments). CI runs on every push to it.
- **A feature** is a branch from `develop` (`feature/<name>`), merged back into it by pull request with a merge commit, so each of its commits stays.
- **A release** is a pull request from `develop` into `main`, then the tag (below).
- **An urgent fix** to what is released is a branch from `main` (`fix/<name>`), merged into `main` by pull request and then into `develop`, so the next release keeps it.

## Before a release: the security review

No release is cut until what changed since the last one has been through the security review. Automated checks run on every change (CI: the tests, the dependency audit, gitleaks, semgrep, the three real-browser checks, the reproducible build); this is the part a person does, with the method of [threats.md](threats.md):

1. **What changed.** `git diff <last tag>..HEAD`: the routes, settings, tables, dependencies and paths out of the host it adds or changes.
2. **The threat model.** A change that adds something to protect, someone who might attack it, or a place where data crosses from one party to another is added to the trust boundaries in [SECURITY.md](../SECURITY.md) and to [threats.md](threats.md).
3. **The areas it touches**, each checked against the enforcement checklist at the end of SECURITY.md and the matching chapter of OWASP ASVS 5.0 (and the OWASP Top 10 for LLM Applications for a change to the assistant or a prompt), with a verdict written down for each.
4. **What it finds** is fixed before the release, with a test that fails without the fix, or entered in SECURITY.md's known gaps with the reason it can wait.
5. **The documents** the change touches (SECURITY.md, ARCHITECTURE.md, threats.md, the legal texts, the screens) are read against the code for what the change made untrue.
6. **After deploying**, `./scripts/host-report.sh` on the host and `./scripts/host-report.sh outside <domain>` from elsewhere, read against the previous run.

The release's lines in `CHANGELOG.md` say it was reviewed and which areas the review covered.

## Cut a release

1. On a branch from `develop`: `npm version <X.Y.Z> --workspaces --include-workspace-root --no-git-tag-version`, move the `Unreleased` lines of `CHANGELOG.md` under the new version (`node scripts/changelog-ready.mjs` says whether it is done; the release workflows refuse the tag otherwise), and commit. Merge it into `develop`, then `develop` into `main`, each by pull request with the checks green.
2. Tag that commit on `main` and push the tag: `git tag vX.Y.Z && git push origin vX.Y.Z`. Nothing else triggers a release.
3. `.github/workflows/release.yml` runs every check, builds the web app from the tagged commit, attests `hashes.txt` and the build, and publishes a GitHub Release (a pre-release for `v0.*`) with both files. To attest is to sign a statement that these files were built from this commit by this workflow. `.github/workflows/images.yml` runs on the same tag and publishes the container images ([verify-build.md](verify-build.md#official-images)).
4. Deploy it: `git checkout vX.Y.Z && ./install.sh -b && sudo systemctl restart spine-web`, then `./scripts/deploy-check.sh vX.Y.Z`, which checks the release's attestation and that the build here is the same list ([verify-build.md](verify-build.md)).

The first time you release from a repository, release a candidate first, such as `X.Y.Z-rc.1` (a version with a `-` is always a pre-release): a failed first run of the release workflow then costs nothing.

## A personal deploy

Build and restart as above, from any commit. The page's footer and `/trust` show the commit, with `-dirty` if the tree had uncommitted changes, so a deploy that is not a release says so.
