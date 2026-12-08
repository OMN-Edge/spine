#!/usr/bin/env node
// Before a release is tagged or published: CHANGELOG.md has a section for this version and nothing left under "Unreleased"
// (docs/releasing.md, step 1). v1.0.0 was tagged again on four later commits without that step, and its tagged changelog
// still calls five of its own fixes unreleased.
//
//   node scripts/changelog-ready.mjs            the version in web/package.json
//   node scripts/changelog-ready.mjs 1.0.1      that version
import { readFileSync } from 'node:fs';

const root = new URL('..', import.meta.url);
const version = process.argv[2] ?? JSON.parse(readFileSync(new URL('web/package.json', root), 'utf8')).version;
const lines = readFileSync(new URL('CHANGELOG.md', root), 'utf8').split('\n');

const problems = [];
if (!lines.includes(`## ${version}`)) problems.push(`CHANGELOG.md has no "## ${version}" section`);
const start = lines.indexOf('## Unreleased');
if (start >= 0) {
  const end = lines.findIndex((l, i) => i > start && l.startsWith('## '));
  const left = lines.slice(start + 1, end < 0 ? undefined : end).filter(l => l.trim() !== '');
  if (left.length) problems.push(`CHANGELOG.md still has ${left.length} line(s) under "Unreleased": move them under "## ${version}"`);
}

if (problems.length) {
  for (const p of problems) console.error(`::error::${p}`);
  process.exit(1);
}
console.log(`CHANGELOG.md is ready for ${version}`);
