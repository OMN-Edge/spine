import { defineConfig } from 'vitest/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  // The tests run against the client's source, so a change there needs no build.
  resolve: { alias: [{ find: /^billing-client\/(.*)\.js$/, replacement: `${path.resolve(here, '../client/src')}/$1.ts` }] },
  test: { globals: true, expect: { requireAssertions: true }, environment: 'node', include: ['src/**/*.test.ts'] },
});
