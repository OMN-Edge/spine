#!/usr/bin/env node
// Before a release or its images are published: no run of any workflow on this commit has failed, in any attempt (a run started again
// keeps only its last result on the page, so each earlier attempt is asked for too), and CI on main passed on it. A failure is a cause
// to find before anything ships, not a run to repeat until it passes (the release of v1.0.0 on a05846d8: its checks failed, the images'
// checks of the same commit passed, and the images went out).
//
//   node scripts/release-gate.mjs                          no failed run so far, and CI on main passed (waited for while it runs)
//   node scripts/release-gate.mjs --wait-for=release       and the release run of this commit finished and passed (images, before pushing)
//   node scripts/release-gate.mjs --wait-for-checks=images and the images run's checks finished and passed (the release, before publishing)
//
// Reads GITHUB_REPOSITORY, GITHUB_SHA, GITHUB_RUN_ID and GITHUB_TOKEN (the workflow needs `actions: read`). Waits up to an hour.
const { GITHUB_REPOSITORY: repo, GITHUB_SHA: sha, GITHUB_RUN_ID: self, GITHUB_TOKEN: token } = process.env;
if (!repo || !sha || !token) { console.error('release-gate: GITHUB_REPOSITORY, GITHUB_SHA and GITHUB_TOKEN are needed'); process.exit(2); }
const arg = name => process.argv.find(a => a.startsWith(`--${name}=`))?.split('=')[1] ?? null;
const waitFor = arg('wait-for');
const waitForChecks = arg('wait-for-checks');
const RED = new Set(['failure', 'timed_out', 'startup_failure']);

const api = async path => {
  const res = await fetch(`https://api.github.com/repos/${repo}${path}`, { headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json' } });
  if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${path}`);
  return res.json();
};
const pause = ms => new Promise(r => setTimeout(r, ms));
const name = run => `${run.name} #${run.run_number} (${run.event}, ${run.html_url})`;

/** Every run on the commit, each earlier attempt of a run started again as its own entry. */
async function runs() {
  const { workflow_runs: latest } = await api(`/actions/runs?head_sha=${sha}&per_page=100`);
  const all = [];
  for (const run of latest) {
    all.push(run);
    for (let attempt = 1; attempt < run.run_attempt; attempt++) all.push({ ...(await api(`/actions/runs/${run.id}/attempts/${attempt}`)), name: `${run.name} (attempt ${attempt})` });
  }
  return all;
}

const deadline = Date.now() + 60 * 60 * 1000;
for (;;) {
  const all = await runs();
  const red = all.filter(r => RED.has(r.conclusion));
  if (red.length) {
    for (const r of red) console.log(`::error::${name(r)} ended ${r.conclusion}`);
    console.log('::error::a run on this commit failed: find the cause and fix it in a new commit; it is not published');
    process.exit(1);
  }
  const waiting = [];
  const ci = all.filter(r => r.name === 'ci' && r.event === 'push' && r.head_branch === 'main');
  if (!ci.some(r => r.conclusion === 'success')) waiting.push(ci.length ? 'CI on main' : 'CI on main (no run of it on this commit yet: was the tag pushed before the merge was?)');
  if (waitFor) {
    const other = all.filter(r => r.name === waitFor && String(r.id) !== self);
    if (!other.some(r => r.conclusion === 'success')) waiting.push(`the ${waitFor} run`);
  }
  if (waitForChecks) {
    const other = all.filter(r => r.name === waitForChecks && String(r.id) !== self);
    let done = false;
    for (const run of other) {
      const { jobs } = await api(`/actions/runs/${run.id}/jobs?per_page=100`);
      const checks = jobs.filter(j => j.name.startsWith('checks /'));
      const bad = checks.find(j => RED.has(j.conclusion));
      if (bad) { console.log(`::error::${bad.name} of ${name(run)} ended ${bad.conclusion}`); process.exit(1); }
      if (checks.length && checks.every(j => j.conclusion === 'success')) done = true;
    }
    if (!done) waiting.push(`the checks of the ${waitForChecks} run`);
  }
  if (!waiting.length) { console.log(`no run on ${sha.slice(0, 8)} failed (${all.length} looked at), CI on main passed${waitFor ? `, the ${waitFor} run passed` : ''}${waitForChecks ? `, the ${waitForChecks} run's checks passed` : ''}`); process.exit(0); }
  if (Date.now() > deadline) { console.log(`::error::still waiting after an hour for ${waiting.join(', ')}`); process.exit(1); }
  console.log(`waiting for ${waiting.join(', ')}`);
  await pause(30000);
}
