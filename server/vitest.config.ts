import { defineConfig } from 'vitest/config';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const core = path.resolve(here, '../core/src');
const billingService = path.resolve(here, '../billing/service/src');
const billingClient = path.resolve(here, '../billing/client/src');

export default defineConfig({
  // The tests run against the core's source, so a change there needs no build; the built server reaches the same files as `spine-core`.
  resolve: {
    alias: [
      { find: /^billing-service\/(.*)\.js$/, replacement: `${billingService}/$1.ts` },
      { find: /^billing-client\/(.*)\.js$/, replacement: `${billingClient}/$1.ts` },
      { find: /^spine-core\/(.*)\.js$/, replacement: `${core}/$1.ts` },
      { find: /^spine-core\/(.*)$/, replacement: `${core}/$1` },
    ],
  },
  test: {
    globals: true,
    // GitHub's machines are slower than a laptop: five seconds, the default, ran out once on a test that takes one.
    testTimeout: 15_000,
    // A test that asserts nothing passes whatever the code does; this makes it fail instead.
    expect: { requireAssertions: true },
    environment: 'node',
    // The tests run the routes the device runs: the first store a test opens holds records. `test:accounts` runs the server's own instead.
    setupFiles: ['./src/__tests__/helpers/own-data-dir.ts', '../core/src/testing/use-records-store.ts', './src/__tests__/helpers/use-providers.ts'],
    // Set here, not in test files: the store captures SPINE_DB_PATH at module load,
    // and ESM hoists imports above any top-level assignment a test makes. Tests
    // that set this themselves silently wrote to the real data/spine.db.
    //
    // ANTHROPIC_API_KEY is emptied so a developer's own key can never turn a test into a
    // live model call: anything that reaches the real adapter fails to construct instead.
    // Tests that need a key set one themselves.
    env: {
      SPINE_DB_PATH: ':memory:',
      // Files the tests write go in a directory of their own, never in the repository's.
      DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'spine-test-data-')),
      ANTHROPIC_API_KEY: '',
      // The server's secret, made for this run and in no file: every signed link and sealed key is made from it, and a process without one refuses
      // to make any (config.ts `serverKey`), as the server does. `buildTestApp` uses the same one.
      SESSION_SECRET: `session-${randomBytes(24).toString('hex')}`,
    },
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      // What ships: not the entry point (the smoke test starts it), not the tests, their helpers or the integration flows.
      exclude: ['src/index.ts', 'src/__tests__/**', 'src/__integration__/**', 'src/testing/**'],
      // The floor, measured 2026-10-31 at 89.2% statements, 80.9% branches and 93.1% lines: `npm run test:coverage` fails below it, so a change that
      // leaves new code untested shows. Raise it when the figures rise; the core's code is measured here through the server's tests that drive it.
      thresholds: { statements: 88, branches: 80, lines: 92 },
    },
  },
});
