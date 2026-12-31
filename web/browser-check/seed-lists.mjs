/**
 * Long lists for the screenshots (`screens.mjs`): 60 accounts with a plan, so the paging of the
 * operator's subscriptions (25 to a page) is seen and not only said, and three invitation rewards on their way to the account. Writes to the accounts store as the CLI does (invented addresses, no payment), with the
 * same environment as the server it is run beside.
 *
 *   node browser-check/seed-lists.mjs owner@example.com [count]
 */
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const [, , email, count = '60'] = process.argv;
if (!email) throw new Error('usage: node browser-check/seed-lists.mjs <email> [count]');
const { useAccountsStore } = await import(pathToFileURL(path.join(root, 'server/dist/store.js')).href);
const { getAccountsStore } = await import('spine-core/store/index.js');
useAccountsStore();
const store = getAccountsStore();
const owner = await store.users.findByEmail(email);
if (!owner) throw new Error(`no account ${email}`);

const day = n => new Date(Date.UTC(2026, 0, 1) + n * 86_400_000).toISOString();
const plans = ['essential', 'premium', 'family'];
for (let n = 1; n <= Number(count); n++) {
  const id = `seed-user-${n}`;
  await store.users.create({ id, email: `seed${n}@example.com`, passwordHash: 'x', createdAt: day(n), verifiedAt: day(n), consent: undefined });
  await store.plans.put(id, {
    plan: plans[n % 3], status: n % 7 === 0 ? 'past_due' : 'active', interval: n % 3 === 0 ? 'month' : 'year', founding: false, current_period_end: day(n + 300), cancel_scheduled: n % 11 === 0,
    started_at: day(n), kind: 'paid', biller: 'stand-in', awaiting: false,
  }, day(n));
}
// Three of them came by the owner's invitation link and chose a plan lately (two on one day), and one reward arrived before: the invitation card shows what is on its way.
if (Number(count) >= 52) {
  const ago = days => new Date(Date.now() - days * 86_400_000).toISOString();
  for (const [n, days] of [[50, 9], [51, 3], [52, 3]]) {
    await store.invitations.record(`seed-user-${n}`, owner.id, ago(days + 5));
    await store.invitations.markBought(`seed-user-${n}`, ago(days), ago(90));
  }
  await store.usage.aiAdd(owner.id, 'bonus:rewarded', 1);
}
console.log(`seeded ${count} accounts with a plan; ${email} is ${owner.id}`);
