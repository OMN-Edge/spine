import { v4 as uuidv4 } from 'uuid';
import type { AccountsStore } from 'spine-core/store/types.js';
import { generatePassword, hashPassword } from './identity/index.js';
import { newSlug } from './practices/slug.js';

/**
 * The invented people of a test copy (docs/integrations.md, "Testing an app"), made by `cli sandbox-people`: whoever builds a clinic's
 * app, two patients to sign in to it, a dentist whose practice is open, and someone at the clinic's front desk. Every name and address is made
 * up, under `.test`, which no one can own. Each account's vault is made in the browser at its first sign-in, as everyone's is: nothing here holds
 * a key.
 */
export const SANDBOX_PEOPLE = [
  { role: 'developer', email: 'dev@example.test' },
  { role: 'patient', email: 'ana@example.test' },
  { role: 'patient', email: 'mihai@example.test' },
  { role: 'dentist', email: 'dentist@example.test' },
  { role: 'front desk', email: 'desk@example.test' },
] as const;

/** The dentist's practice, open from the start: on a test copy the person who runs the command is the one who would review it. */
const PRACTICE = {
  title: 'Dr.', name: 'Elena Probă', practises: 'Dentist', about: 'An invented practice on a test copy of Spine.',
  languages: ['Română', 'English'], hours: 'Mon-Fri 9-17', places: ['Clinica Exemplu, Strada Inventată 1'], photo: null,
};

export interface SandboxPerson { role: string; email: string; password: string | null }

/** Makes the people who are not there yet; one already there keeps its password, which is not shown again (the dentist gets an open practice if it has none). */
export async function makeSandboxPeople(store: AccountsStore, now: string): Promise<SandboxPerson[]> {
  const made: SandboxPerson[] = [];
  for (const p of SANDBOX_PEOPLE) {
    const there = await store.users.findByEmail(p.email);
    let password: string | null = null;
    const id = there?.id ?? uuidv4();
    if (!there) {
      password = generatePassword();
      await store.users.create({ id, email: p.email, passwordHash: await hashPassword(password), createdAt: now, verifiedAt: now });
    }
    // The dentist's practice is made whenever it is not open, so a run that stopped half way, or an account made before by create-user, ends with one.
    if (p.role === 'dentist' && (await store.practices.mine(id))?.state !== 'open') {
      await store.practices.save(id, PRACTICE, newSlug(), now);
      await store.practices.setRegister(id, { body: 'cmsr', number: '00000000', link: null, found: null }, now);
      await store.practices.decide(id, 'open', null, 'command line', now);
      await store.staff.log({ at: now, actor_id: null, subject_id: id, kind: 'practice_open', detail: JSON.stringify({ by: 'command line' }) });
    }
    made.push({ role: p.role, email: p.email, password });
  }
  return made;
}

/** Opens an app that waits for review, as the support job would; recorded in the operator's log as done from the command line. */
export async function openApp(store: AccountsStore, appId: string, now: string): Promise<'opened' | 'open already' | 'declined' | 'none'> {
  const app = await store.apps.byId(appId);
  if (!app) return 'none';
  if (app.state === 'open') return 'open already';
  if (app.state !== 'review') return 'declined';
  if (!(await store.apps.decide(appId, 'open', null, 'command line', now))) return 'none';
  await store.staff.log({ at: now, actor_id: null, subject_id: appId, kind: 'clinic_app_open', detail: JSON.stringify({ by: 'command line' }) });
  return 'opened';
}
