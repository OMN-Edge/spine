#!/usr/bin/env bash
# Keeps this host on the newest commit of a branch (docs/releasing.md, "Following a branch"): run by spine-update.timer every five minutes, from
# the copy `sudo ./install.sh -u` puts in /usr/local/lib/spine (root's, so nobody who can write the checkout can change what root runs).
#
# A commit is taken only once every CI workflow on it passed. It is built in a folder beside the checkout, so a build that fails changes nothing
# (three tries, then the commit is skipped). Then the data is backed up, the services stop, the checkout moves to the commit and the new build
# replaces the old, the services start, and if the server does not answer /healthz within two minutes the previous build comes back. Each step
# is in the journal: journalctl -u spine-update.
#
# Root only runs this file, systemctl and curl; every git, npm and file operation runs as the checkout's owner. Settings: SPINE_CHECKOUT (the
# checkout; the unit sets it), SPINE_UPDATE_BRANCH (default develop), SPINE_UPDATE_REPO (default origin as an https address: the repository is
# public and nothing here holds a credential). `--build-only` stops after the build and needs no root: a dry run of everything but the switch
# (SPINE_UPDATE_WORK: where to build, default beside the checkout).
set -euo pipefail
ONLY_BUILD=0; [ "${1:-}" = "--build-only" ] && ONLY_BUILD=1

SPINE_DIR="${SPINE_CHECKOUT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
OWNER="$(stat -c '%U' "${SPINE_DIR}")"
# Root's own copy has no checkout around it: without SPINE_CHECKOUT it would look at /usr/local. And git, npm and the files are never root's.
[ -e "${SPINE_DIR}/.git" ] && [ -f "${SPINE_DIR}/install.sh" ] || { echo "${SPINE_DIR} is not Spine's checkout: set SPINE_CHECKOUT (sudo ./install.sh -u does)" >&2; exit 1; }
[ "${OWNER}" != "root" ] || { echo "${SPINE_DIR} belongs to root: it is built and run as the user who owns it, never as root" >&2; exit 1; }
WORK="${SPINE_UPDATE_WORK:-$(dirname "${SPINE_DIR}")}"
NEXT="${WORK}/$(basename "${SPINE_DIR}").next"
PREVIOUS="${WORK}/$(basename "${SPINE_DIR}").previous"
ROOT=0; [ "$(id -u)" -eq 0 ] && ROOT=1
if [ "${ROOT}" -eq 0 ] && [ "${ONLY_BUILD}" -eq 0 ]; then echo "needs root (it restarts the services); --build-only does not" >&2; exit 1; fi
STATE="${STATE_DIRECTORY:-$([ "${ROOT}" -eq 1 ] && echo /var/lib/spine-update || echo "${WORK}/spine-update-state")}"
mkdir -p "${STATE}"
# One run at a time: the timer's, or one started by hand.
exec 9>"${STATE}/lock"; flock -n 9 || exit 0

env_value() { { grep -E "^${1}=" "${SPINE_DIR}/.env" 2>/dev/null || true; } | tail -n1 | cut -d= -f2- | tr -d "\"'"; }
BRANCH="${SPINE_UPDATE_BRANCH:-$(env_value SPINE_UPDATE_BRANCH)}"; BRANCH="${BRANCH:-develop}"
PORT="$(env_value PORT)"; PORT="${PORT:-3000}"
[[ "${BRANCH}" =~ ^[A-Za-z0-9._/-]+$ ]] || { echo "SPINE_UPDATE_BRANCH is not a branch name" >&2; exit 1; }
[[ "${PORT}" =~ ^[0-9]+$ ]] || { echo "PORT is not a number" >&2; exit 1; }
as_owner() { if [ "${ROOT}" -eq 1 ]; then runuser -u "${OWNER}" -- env HOME="$(getent passwd "${OWNER}" | cut -d: -f6)" "$@"; else "$@"; fi; }
git_live() { as_owner git -C "${SPINE_DIR}" "$@"; }
say() { echo "[follow ${BRANCH}] $*"; }

repo="${SPINE_UPDATE_REPO:-$(env_value SPINE_UPDATE_REPO)}"
[ -n "${repo}" ] || repo="$(git_live remote get-url origin | sed -E 's#^git@github\.com:#https://github.com/#')"
slug="$(echo "${repo}" | sed -E 's#^https://github\.com/##; s#\.git$##')"
[[ "${slug}" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || { echo "the repository is not a GitHub address: ${repo}" >&2; exit 1; }

# 0. The copy root runs is the one install.sh -u made: say when the checkout holds a newer one.
if [ "${ROOT}" -eq 1 ] && ! cmp -s "${BASH_SOURCE[0]}" "${SPINE_DIR}/scripts/follow-branch.sh"; then
  say "scripts/follow-branch.sh in the checkout differs from the one installed: sudo ./install.sh -u puts it in place"
fi

# 1. What the branch points at now, against what this script last deployed (not HEAD: a deploy cut short leaves HEAD moved and the build not;
# and on its first run nothing is known of the build that runs, so it deploys the branch as it is).
git_live fetch -q "${repo}" "+refs/heads/${BRANCH}:refs/remotes/origin/${BRANCH}" || { say "GitHub could not be reached"; exit 0; }
want="$(git_live rev-parse "refs/remotes/origin/${BRANCH}")"
deployed="$(cat "${STATE}/deployed" 2>/dev/null || true)"
[ "${want}" != "${deployed}" ] || exit 0
if grep -qx "${want}" "${STATE}/refused" 2>/dev/null; then exit 0; fi

# A change made by hand in the checkout would be carried into what runs, or stop the checkout from moving: a person decides first.
if [ -n "$(git_live status --porcelain --untracked-files=no)" ]; then say "${want:0:8}: the checkout has local changes; not deploying until they are committed or undone"; exit 0; fi

# 2. Only a commit whose every CI workflow finished and passed (a workflow run again and passing is enough). Not finished, or failed: looked
# at again on the next tick.
runs="$(curl -fsS --max-time 30 -H 'Accept: application/vnd.github+json' "https://api.github.com/repos/${slug}/actions/runs?head_sha=${want}&per_page=100")" \
  || { say "${want:0:8}: GitHub did not say how CI went (it limits how often it is asked); trying again later"; exit 0; }
verdict="$(printf '%s' "${runs}" | node -e '
  let s = ""; process.stdin.on("data", d => s += d).on("end", () => {
    const j = JSON.parse(s), runs = j.workflow_runs ?? [];
    if (runs.length === 0 || j.total_count > runs.length || runs.some(r => r.status !== "completed")) return console.log("wait");
    console.log(runs.every(r => r.conclusion === "success") ? "pass" : "fail");
  });')"
if [ "${verdict}" = "wait" ]; then say "${want:0:8}: CI has not finished"; exit 0; fi
if [ "${verdict}" != "pass" ]; then say "${want:0:8}: CI did not pass; not deployed"; exit 0; fi

# 3. Build it beside the checkout: what runs is not touched yet.
say "${want:0:8}: building"
git_live worktree prune
if [ ! -e "${NEXT}/.git" ]; then
  # Made empty by root (the folder above may be root's), then filled by git as the owner.
  if [ "${ROOT}" -eq 1 ]; then { [ ! -e "${NEXT}" ] && [ ! -L "${NEXT}" ]; } || rm -rf --one-file-system "${NEXT}"; install -d -o "${OWNER}" "${NEXT}"; else mkdir -p "${NEXT}"; fi
  git_live worktree add -q --detach "${NEXT}" "${want}"
fi
if ! ( cd "${NEXT}" && as_owner git checkout -q --detach "${want}" && as_owner git clean -qfdx && as_owner npm ci --no-audit --no-fund && as_owner npm run build ); then
  # Three tries (npm may have met a network that was down), then the commit is left for the next one.
  echo "${want}" >> "${STATE}/build-failed"
  if [ "$(grep -cx "${want}" "${STATE}/build-failed")" -ge 3 ]; then echo "${want}" >> "${STATE}/refused"; fi
  say "${want:0:8}: the build failed; nothing changed"; exit 1
fi
if [ "${ONLY_BUILD}" -eq 1 ]; then say "${want:0:8}: built in ${NEXT} (--build-only: nothing else done)"; exit 0; fi

# What a build makes that the services read: the installed packages, and each workspace's own packages and dist (the workspaces named in the
# root package.json, so nothing else in the checkout, its data least of all, is ever copied over or removed).
outputs="node_modules $(as_owner node -e 'for (const w of require(process.argv[1]).workspaces ?? []) if (/^[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)?$/.test(w)) console.log(`${w}/node_modules ${w}/dist`)' "${NEXT}/package.json")"
copy_outputs() { # from to, as the owner
  local d
  for d in ${outputs}; do
    if [ -d "$1/${d}" ]; then as_owner mkdir -p "$2/${d}" && as_owner rsync -a --delete "$1/${d}/" "$2/${d}/" || return 1
    else as_owner rm -rf "${2:?}/${d}" || return 1; fi
  done
}
services() { systemctl "$1" spine-web; if systemctl is-enabled --quiet spine-relay 2>/dev/null; then systemctl "$1" spine-relay; fi; }
answers() { for _ in $(seq 1 24); do sleep 5; curl -fsS --max-time 5 "http://127.0.0.1:${PORT}/healthz" >/dev/null 2>&1 && return 0; done; return 1; }

# 4. Back up the data, keep what runs now, stop, move the checkout, put the new build in place, start.
over="${deployed:0:8}"; say "${want:0:8}: deploying over ${over:-what ran before}"
if systemctl cat spine-backup.service >/dev/null 2>&1 && ! systemctl start spine-backup.service; then say "${want:0:8}: the backup before it failed; not deployed"; exit 1; fi
[ -d "${PREVIOUS}" ] || install -d -o "${OWNER}" "${PREVIOUS}"
copy_outputs "${SPINE_DIR}" "${PREVIOUS}"
have="$(git_live rev-parse HEAD)"
if services stop && git_live checkout -q --detach "${want}" && copy_outputs "${NEXT}" "${SPINE_DIR}" && services start && answers; then
  echo "${want}" > "${STATE}/deployed"; say "${want:0:8}: running"; exit 0
fi

# 5. It did not move, or did not answer: the previous build comes back, and this commit is not tried again.
say "${want:0:8}: did not come up; going back to ${have:0:8}"
echo "${want}" >> "${STATE}/refused"
services stop || true
git_live checkout -q --detach "${have}" || true
copy_outputs "${PREVIOUS}" "${SPINE_DIR}" || true
services start || true
if answers; then echo "${have}" > "${STATE}/deployed"; say "${have:0:8}: running again"; else say "${have:0:8}: does not answer either: look at journalctl -u spine-web"; fi
exit 1
