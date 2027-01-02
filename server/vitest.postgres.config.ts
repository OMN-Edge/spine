import { defineConfig, mergeConfig } from 'vitest/config';
import base from './vitest.config.js';

/**
 * The tests of the accounts' routes, run on the Postgres adapter (over PGlite, Postgres in WebAssembly): `npm run test:postgres`. The same
 * list as `test:accounts` without the backup, which snapshots a SQLite file; a Postgres database is backed up by its host.
 */
export default mergeConfig(base, defineConfig({
  test: {
    setupFiles: ['../core/src/testing/use-postgres-store.ts'],
    include: [
      'accounts', 'auth', 'sessions', 'second-factor', 'email-second-factor', 'totp', 'passkeys', 'vault', 'relay-routes', 'shared', 'share-shell', 'own-account',
      'cli', 'signup-allowances', 'config', 'mail', 'billing', 'billing-events', 'billing-change', 'billing-withdrawal', 'billing-leaving', 'billing-settings', 'billing-admin-subscriptions', 'paging', 'growth', 'signup-caps', 'objects', 'emergency', 'delegation', 'family', 'links', 'reminder-dates', 'invitations', 'fair-use', 'carry', 'shared-limits', 'jobs', 'staff', 'support', 'practices', 'inboxes', 'inbox-history', 'delivery-outcomes', 'history-window', 'inbox-caps', 'inbox-studies', 'apps', 'silent-signin', 'backbone', 'backbone-proof', 'backbone-members', 'clinic-people', 'clinic-billing', 'patient-deposits', 'retries', 'developers', 'plan-state',
    ].map(name => `src/__tests__/${name}.test.ts`),
  },
}));
