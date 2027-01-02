// An open clinic app of an account, with two clinics that keep records, put straight in the server's own database: what a developer has after months of work, for the check of what they
// pay (`buy-flow.mjs`). Run with the server's environment: `node seed-clinics.mjs <email>`; prints the app's id. Nothing here is real: the names are invented and the records have no bytes.
import { randomBytes } from 'node:crypto';
import { useAccountsStore } from '../../server/dist/store.js';
import { getAccountsStore } from '../../core/dist/store/index.js';

await useAccountsStore();
const store = getAccountsStore();
const user = await store.users.findByEmail(process.argv[2]);
const id = () => randomBytes(16).toString('base64url');
const now = new Date().toISOString();
const appId = id();
await store.apps.register(user.id, { id: appId, name: 'Cabinet Exemplu', contact: '', redirect_uris: ['https://cabinet.example/back'], sign_key: randomBytes(32).toString('base64url'), box_key: randomBytes(32).toString('base64url'), secret_hash: null }, now);
await store.apps.decide(appId, 'open', null, 'check', now);
for (const [name, patients, gigabytes] of [['Clinica Nord', 3, 62], ['Clinica Stomatologică Sud', 1, 4]]) {
  const clinic = id(), member = id();
  await store.backbone.createClinic(user.id, { id: clinic, app_id: appId, name, recovery_key: 'rk', access: 'care_team_and_admins', recovery_wrapped: 'rw', recovery_mark: 'rm', member: { id: member, public_key: 'pk', wrapped: 'w', start_mark: 'sm' } }, now);
  for (let n = 0; n < patients; n++) {
    const file = id();
    await store.backbone.createCareFile(clinic, { file_id: file, created_by: member, care_team: [member], keys: [{ member_id: member, public_key: 'pk', wrapped: 'w' }], recovery_wrapped: 'r', stale: false }, now);
    const kept = await store.backbone.putRecord(clinic, { id: id(), clinic_id: clinic, file_id: file, key_version: 1, size: Math.round((gigabytes / patients) * 1024 ** 3), created_by: member, created_at: now }, 2 ** 50, 'care');
    if (kept !== 'ok') throw new Error(`the record was not kept: ${kept}`);
  }
}
await store.close();
console.log(appId);
