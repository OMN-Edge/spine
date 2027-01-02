import { emailSecondFactorRequired } from './identity/index.js';
import { formatReport, usageReport } from './usage-report.js';
import { pathToFileURL } from 'url';
import { v4 as uuidv4 } from 'uuid';
import { getAccountsStore } from 'spine-core/store/index.js';
import { loadStoreConfig, resolveBackupDir } from 'spine-core/config.js';
import { objects } from './objects/index.js';
import { openPool } from 'spine-core/store/postgres/pool.js';
import { setRelayLogin } from 'spine-core/store/postgres/relay-role.js';
import { billing, BillingError, forgetCustomer } from './billing/client.js';
import { customerInStep, endGrantedCopy, stillRenews } from './billing/subscription.js';
import { BillingHolds } from './billing/leave.js';
import { billingOn } from './billing/settings.js';
import { ALLOWANCE_CEILING, ALLOWANCE_DAYS, ALLOWANCE_MAX_DAYS, RESET_TTL_MS, DeletionUnfinished, accountDeletedMail, approvedMail, deleteAccount, describeAccount, issueUserToken, resetLink, signInLink } from './identity/index.js';
import { getMailer } from './mail/index.js';
import { adminEmails, loadRegistrationMode } from './config.js';

import { claimWelcome } from './lifecycle.js';
import { useAccountsStore } from './store.js';
import { useModelProviders } from './providers.js';
import { newReceiptKey } from './relay/receipt-key.js';
import {
  checkPasswordPolicy,
  generatePassword,
  hashPassword,
  isPlausibleEmail,
  normaliseEmail,
} from './identity/index.js';
import { reasonOf } from './failure.js';
import { isLocalInstance, onlyTestPeople } from './sandbox-host.js';
import { makeSandboxPeople, openApp } from './sandbox.js';
import { giveApp } from './apps/give.js';

/**
 * Operator commands. Accounts are created here, not through the web app: there is
 * no open signup yet, and an instance with no mailer has no other way in.
 *
 *   npm run cli -- create-user <email> [--password-stdin]
 *   npm run cli -- set-password <email> [--password-stdin]
 *   npm run cli -- reset-link <email> [--hours N]
 *   npm run cli -- disable-2fa <email>
 *   npm run cli -- approve-user <email>
 *   npm run cli -- allow-signup <email> [--days=14]   under SPINE_REGISTRATION=approval: the address is let in when it signs up and confirms its link (SECURITY.md M-44)
 *   npm run cli -- allowed-signups
 *   npm run cli -- allow-signup-remove <email>
 *   npm run cli -- delete-user <email> [--yes]
 *   npm run cli -- grant-plan <email> [--days=N] [--plan=premium|family]
 *   npm run cli -- revoke-plan <email>
 *   npm run cli -- old-billing   what the billing Spine ran itself before left unfinished: counts only, nothing changed (docs/billing.md)
 *   npm run cli -- waitlist
 *   npm run cli -- waitlist-remove <email>
 *   npm run cli -- metrics [--days=N]
 *   npm run cli -- list-users
 *   npm run cli -- open-app <app-id>   opens a clinic app that waits for review, as the support job would (docs/integrations.md)
 *   npm run cli -- give-app <app-id> <email>   gives a clinic app whose developer's account was deleted to another account, as the support job would
 *   npm run cli -- clinic-month-paid <app-id>   the month a clinic app's last billing ended without was paid another way: billing can be set up again (docs/billing.md, "Clinics")
 *   npm run cli -- sandbox-people   on a test copy only: invented people to try a clinic app with, their passwords printed once
 *   npm run cli -- usage [--month=YYYY-MM] [--top=N]   what each account really used, and how near the hidden ceilings (estimates, numbers only)
 *   npm run cli -- receipt-key   a new key for the relay's receipts of translations: the line for relay.env and the line for .env (SECURITY.md M-56)
 *   npm run cli -- relay-login   the relay's own login to a Postgres database, its password read from standard input (SECURITY.md S-143)
 *   npm run cli -- check-vault [--restore] [--record] [--server-stopped]   the vault's sealed objects checked against what was stored, with what the backup holds of each damaged one
 *   npm run check-embeddings      (with relay.env too: the embedding provider's settings are the relay's)
 *
 * Without --password-stdin a password is generated and printed once. It is never
 * stored anywhere readable and cannot be shown again.
 */


export interface CliIo {
  out(line: string): void;
  err(line: string): void;
  /** First line of standard input, for --password-stdin. */
  readPassword(): Promise<string>;
}

const USAGE = `usage:
  create-user <email> [--password-stdin]
  set-password <email> [--password-stdin]
  reset-link <email> [--hours N]
  disable-2fa <email>
  approve-user <email>
  allow-signup <email> [--days=14]
  allowed-signups
  allow-signup-remove <email>
  grant-plan <email> [--days=N] [--plan=premium|family]
  revoke-plan <email>
  old-billing
  waitlist
  waitlist-remove <email>
  metrics [--days=N]
  delete-user <email> [--yes]
  list-users
  open-app <app-id>
  give-app <app-id> <email>
  clinic-month-paid <app-id>
  sandbox-people
  usage [--month=YYYY-MM] [--top=N]
  receipt-key
  relay-login
  check-vault [--restore] [--record] [--server-stopped]
  check-embeddings`;

async function choosePassword(flags: string[], io: CliIo): Promise<{ password: string; generated: boolean }> {
  if (flags.includes('--password-stdin')) {
    return { password: (await io.readPassword()).replace(/\r?\n$/, ''), generated: false };
  }
  return { password: generatePassword(), generated: true };
}

/** Returns the process exit code. */
export async function runCli(args: string[], io: CliIo): Promise<number> {
  const [command, ...rest] = args;
  const flags = rest.filter(arg => arg.startsWith('--'));
  const positional = rest.filter(arg => !arg.startsWith('--'));
  if (command === 'receipt-key') {
    // Printed once and kept nowhere: the seed goes in the relay's settings, the public half in the server's (beside an old one while it is still accepted).
    const { seed, publicKey } = newReceiptKey();
    io.out(`SPINE_RELAY_RECEIPT_KEY=${seed}`);
    io.out(`SPINE_RECEIPT_KEYS=${publicKey}`);
    return 0;
  }
  if (command === 'relay-login') {
    const config = loadStoreConfig();
    if (config.adapter !== 'postgres') { io.err('relay-login is for SPINE_STORE=postgres'); return 2; }
    const pool = openPool(config.location);
    try { await setRelayLogin(pool, (await io.readPassword()).trim()); } catch (err) { io.err(reasonOf(err)); return 1; } finally { await pool.end(); }
    io.out('the relay may sign in to the database as spine_relay, with the password given');
    return 0;
  }
  const store = getAccountsStore();

  switch (command) {
    case 'create-user': {
      const email = normaliseEmail(positional[0] ?? '');
      if (!isPlausibleEmail(email)) {
        io.err('create-user needs a valid email address');
        return 2;
      }
      if (await store.users.findByEmail(email)) {
        io.err(`an account for ${email} already exists`);
        return 1;
      }

      const { password, generated } = await choosePassword(flags, io);
      const problem = checkPasswordPolicy(password);
      if (problem) {
        io.err(problem);
        return 1;
      }

      await store.users.create({
        id: uuidv4(),
        email,
        passwordHash: await hashPassword(password),
        createdAt: new Date().toISOString(),
        // The operator vouches for the address, so there is nothing to confirm.
        verifiedAt: new Date().toISOString(),
      });

      io.out(`created ${email}`);
      io.out('at its first sign-in the account agrees to the privacy notice and the terms (docs/legal/), then chooses its own password and receives its recovery kit');
      io.out('the password below only gets the person to that screen; it is replaced there and Spine keeps no copy of the new one');
      if (generated) io.out(`password (shown once): ${password}`);
      return 0;
    }

    case 'set-password': {
      const email = normaliseEmail(positional[0] ?? '');
      const user = await store.users.findByEmail(email);
      if (!user) {
        io.err(`no account for ${email}`);
        return 1;
      }

      // An account with a vault signs in with a value its device derives from the master password. A password set here would be a second
      // credential the person's device never sends, and could not open the records: the way back is the reset link and the recovery kit.
      if (await store.vault.getKeys(user.id)) {
        io.err(`${email} has a vault: its password is chosen on the person's device. Send a reset link (reset-link) and have them use their recovery kit`);
        return 1;
      }

      const { password, generated } = await choosePassword(flags, io);
      const problem = checkPasswordPolicy(password);
      if (problem) {
        io.err(problem);
        return 1;
      }

      await store.users.setPassword(user.id, await hashPassword(password));
      io.out(`password changed for ${email}; their other sessions are signed out`);
      if (generated) io.out(`password (shown once): ${password}`);
      return 0;
    }

    case 'reset-link': {
      const email = normaliseEmail(positional[0] ?? '');
      const user = await store.users.findByEmail(email);
      if (!user) {
        io.err(`no account for ${email}`);
        return 1;
      }

      // Works without a mailer, which is the point: this is how an instance that
      // sends no mail recovers an account. Single-use, like the emailed kind.
      const hoursFlag = flags.find(flag => flag.startsWith('--hours='));
      const hours = hoursFlag ? Number(hoursFlag.split('=')[1]) : 1;
      if (!Number.isFinite(hours) || hours <= 0 || hours > 72) {
        io.err('--hours must be between 0 and 72');
        return 2;
      }

      const token = await issueUserToken(user.id, 'reset', hours === 1 ? RESET_TTL_MS : hours * 3_600_000);
      io.out(`one-time link for ${email}, valid ${hours} hour${hours === 1 ? '' : 's'}:`);
      io.out(resetLink(token));
      return 0;
    }

    case 'disable-2fa': {
      const email = normaliseEmail(positional[0] ?? '');
      const user = await store.users.findByEmail(email);
      if (!user) {
        io.err(`no account for ${email}`);
        return 1;
      }
      const hadTotp = !!(await store.users.getTotp(user.id));
      const hadEmail = user.email_second_factor === 1;
      if (!hadTotp && !hadEmail) {
        io.out(`${email} has no two-factor to turn off`);
        return 0;
      }

      // For a lost phone with no recovery codes, or a mailbox that is gone. Turning off the authenticator also ends their sessions, so a
      // session opened by whoever has the phone does not outlive the reset.
      if (hadTotp) await store.users.disableTotp(user.id);
      if (hadEmail) await store.users.setEmailSecondFactor(user.id, false);
      io.out(`two-factor turned off for ${email}${hadTotp ? '; their sessions are signed out' : ''}`);
      if (emailSecondFactorRequired()) io.out('SPINE_EMAIL_2FA=required is set: an account with no authenticator is still sent a code by mail');
      return 0;
    }

    case 'delete-user': {
      const email = normaliseEmail(positional[0] ?? '');
      const user = await store.users.findByEmail(email);
      if (!user) {
        io.err(`no account for ${email}`);
        return 1;
      }

      const held = await describeAccount(user.id);
      if (!flags.includes('--yes')) {
        io.err(
          `${email} has ${held.objects} sealed object(s) in its vault. ` +
            'Deleting removes them, the keys that open them and its sealed share links, and cannot be undone. ' +
            'Run again with --yes to do it.',
        );
        return 1;
      }

      // As for an owner deleting it: a subscription that renews would go on charging a person who has no account to cancel it from.
      if (await stillRenews(store, user.id)) {
        io.err(`${email} has a paid plan that renews: stop it on the billing service's dashboard first`);
        return 1;
      }

      const farewell = accountDeletedMail(user, new Date().toISOString());
      try { await deleteAccount(user.id); } catch (err) {
        if (err instanceof BillingHolds || err instanceof DeletionUnfinished) { io.err(err.message); return 1; }
        throw err;
      }
      io.out(`deleted ${email}: ${held.objects} sealed object(s)`);
      const mailer = getMailer();
      if (mailer.enabled) io.out(await mailer.send(farewell).then(() => 'the address was told by mail', () => 'the mail to the address could not be sent'));
      io.out('database snapshots already taken still hold the rows until they are pruned');
      return 0;
    }

    // For an account that signed up under SPINE_REGISTRATION=approval. Its address counts as confirmed from here: the operator vouches for it.
    case 'approve-user': {
      const email = normaliseEmail(positional[0] ?? '');
      const user = await store.users.findByEmail(email);
      if (!user) { io.err(`no account for ${email}`); return 1; }
      if (!(await store.users.approve(user.id, new Date().toISOString()))) { io.err(`${email} is not waiting for approval`); return 1; }
      // The page told them they would be written to when the account is ready, so the command writes, as approving in the app does. Waited for:
      // this process ends with the command. A mail that cannot be sent does not undo the approval; the operator is told to say it themselves.
      const mailer = getMailer();
      const told = mailer.enabled && (await mailer.send(approvedMail(user, signInLink(), await claimWelcome(store, user.id))).then(() => true, () => false));
      io.out(`approved ${email}; they can sign in now${told ? ', and a message says so' : mailer.enabled ? '. The message could not be sent: tell them yourself' : '. No mailer is set up: tell them yourself'}`);
      return 0;
    }

    // An address let in before it asks (SECURITY.md M-44): its sign-up is approved when the confirmation link is used, so the link still decides whose
    // the account is (S-98). With no mailer there is no link, and whoever typed the address first would have it: refused.
    case 'allow-signup': {
      const email = normaliseEmail(positional[0] ?? '');
      if (!isPlausibleEmail(email)) { io.err('allow-signup needs a valid email address'); return 2; }
      if (loadRegistrationMode() !== 'approval') { io.err('allow-signup is for SPINE_REGISTRATION=approval; with other modes it would do nothing'); return 2; }
      if (!getMailer().enabled) { io.err('no mailer is set up, so nobody would confirm the address: use create-user, and give them the password yourself'); return 2; }
      if (adminEmails().has(email)) { io.err(`${email} is an administrator's address (SPINE_ADMIN_EMAILS): approve it with approve-user once it has confirmed the address and you know whose it is`); return 2; }
      const daysFlag = flags.find(flag => flag.startsWith('--days='));
      const days = daysFlag ? Number(daysFlag.split('=')[1]) : ALLOWANCE_DAYS;
      if (!Number.isInteger(days) || days < 1 || days > ALLOWANCE_MAX_DAYS) { io.err(`--days must be a whole number from 1 to ${ALLOWANCE_MAX_DAYS}`); return 2; }
      const account = await store.users.findByEmail(email);
      if (account?.approved === 1) { io.err(`${email} has an account already`); return 1; }
      if (account?.email_verified_at) { io.err(`${email} has confirmed the address and waits: approve-user lets them in`); return 1; }
      const now = new Date();
      await store.allowances.prune(now.toISOString());
      if (!(await store.allowances.list(now.toISOString())).some(entry => entry.email.toLowerCase() === email) && (await store.allowances.count()) >= ALLOWANCE_CEILING) {
        io.err(`the list holds ${ALLOWANCE_CEILING} addresses, as many as it may: remove some first`);
        return 1;
      }
      const until = new Date(now.getTime() + days * 86_400_000).toISOString();
      await store.allowances.allow(email, now.toISOString(), until);
      io.out(`${email} may sign up until ${until.slice(0, 10)}: the account is ready once they confirm the address by the link Spine mails them`);
      return 0;
    }

    case 'allowed-signups': {
      const list = await store.allowances.list(new Date().toISOString());
      for (const entry of list) io.out(`${entry.email}\t${entry.created_at.slice(0, 10)}\tuntil ${entry.until.slice(0, 10)}`);
      io.err(`${list.length} address${list.length === 1 ? '' : 'es'}`);
      return 0;
    }

    case 'allow-signup-remove': {
      const email = normaliseEmail(positional[0] ?? '');
      if (!(await store.allowances.remove(email))) { io.err(`${email} is not on the list`); return 1; }
      io.out(`removed ${email}`);
      return 0;
    }

    // The paid plan without a payment: for a friend, a tester, a press account. It ends on its own, and shows as the operator's in the app.
    case 'grant-plan': {
      const email = normaliseEmail(positional[0] ?? '');
      const user = await store.users.findByEmail(email);
      if (!user) { io.err(`no account for ${email}`); return 1; }
      const daysFlag = flags.find(flag => flag.startsWith('--days='));
      const days = daysFlag ? Number(daysFlag.split('=')[1]) : 365;
      if (!Number.isInteger(days) || days < 1 || days > 3650) { io.err('--days must be a whole number from 1 to 3650'); return 2; }
      const planFlag = flags.find(flag => flag.startsWith('--plan='))?.split('=')[1] ?? 'premium';
      if (planFlag !== 'essential' && planFlag !== 'premium' && planFlag !== 'family') { io.err('--plan must be essential, premium or family'); return 2; }
      if (!billingOn()) { io.err('plans are off here (SPINE_BILLING): every account has everything already'); return 1; }
      const until = new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
      try {
        await billing().grant(user.id, { plan: planFlag, until });
      } catch (err) {
        if (err instanceof BillingError) { io.err(`billing did not give it: ${err.body.error}`); return 1; }
        throw err;
      }
      // Billing tells of it by an event too; read here as well, so it holds at once.
      await customerInStep(store, user.id);
      io.out(`${email} has the ${planFlag} plan until ${until} (shown to them as granted)`);
      return 0;
    }

    // What the billing Spine ran itself left unfinished in this database (docs/billing.md, "Upgrading from the billing Spine ran itself"): numbers alone, and nothing is changed.
    case 'old-billing': {
      const left = await store.maintenance.oldBilling();
      if (!left) { io.out('this database has nothing of the old billing'); return 0; }
      io.out(`subscriptions that have not ended: ${left.subscriptions}`);
      io.out(`invoices not finished: ${left.invoices}`);
      io.out(`withdrawals not decided: ${left.withdrawals}`);
      io.out(`founding places sold: ${left.founding}`);
      return 0;
    }

    case 'revoke-plan': {
      const email = normaliseEmail(positional[0] ?? '');
      const user = await store.users.findByEmail(email);
      if (!user) { io.err(`no account for ${email}`); return 1; }
      if (!billingOn()) { io.err('plans are off here (SPINE_BILLING)'); return 1; }
      try {
        await billing().revokeGrant(user.id);
        forgetCustomer(user.id);
        await customerInStep(store, user.id);
      } catch (err) {
        if (!(err instanceof BillingError)) throw err;
        // 409 is the service's answer for a customer with no given plan: one given before the service was there is known only here. Any other refusal says nothing of the plan.
        if (err.status !== 409) { io.err(`billing did not end it, and nothing was changed: ${err.body.error}`); return 1; }
        if (!(await endGrantedCopy(store, user.id))) { io.err(`${email} has no granted plan`); return 1; }
      }
      io.out(`the granted plan of ${email} has ended`);
      return 0;
    }

    // The people who asked to be told when Spine opens, one address a line with the day and where they asked, to paste into a mailing tool.
    case 'waitlist': {
      const list = await store.waitlist.list();
      for (const entry of list) io.out(`${entry.email}\t${entry.created_at.slice(0, 10)}\t${entry.source ?? ''}`);
      io.err(`${list.length} address${list.length === 1 ? '' : 'es'}`);
      return 0;
    }

    case 'waitlist-remove': {
      const email = normaliseEmail(positional[0] ?? '');
      if (!(await store.waitlist.remove(email))) { io.err(`${email} is not on the list`); return 1; }
      io.out(`removed ${email}`);
      return 0;
    }

    // How the loops in the marketing plan are doing: counts by name over the last N days (default 30). Never who.
    case 'metrics': {
      const daysFlag = flags.find(flag => flag.startsWith('--days='));
      const days = daysFlag ? Number(daysFlag.split('=')[1]) : 30;
      if (!Number.isInteger(days) || days < 1 || days > 3650) { io.err('--days must be a whole number from 1 to 3650'); return 2; }
      const since = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
      const totals = await store.metrics.totals(since);
      for (const t of totals) io.out(`${t.name}\t${t.total}`);
      if (totals.length === 0) io.out(`nothing counted since ${since}`);
      return 0;
    }

    case 'usage': {
      const month = flags.find(f => f.startsWith('--month='))?.slice('--month='.length) ?? new Date().toISOString().slice(0, 7);
      if (!/^\d{4}-\d{2}$/.test(month)) { io.err('--month must be YYYY-MM'); return 2; }
      const top = Number(flags.find(f => f.startsWith('--top='))?.slice('--top='.length) ?? 20);
      for (const line of formatReport(await usageReport(store, month), month, Number.isInteger(top) && top > 0 ? top : 20)) io.out(line);
      return 0;
    }
    case 'list-users': {
      const users = await store.users.list();
      if (users.length === 0) io.out('no accounts');
      for (const user of users) {
        const status = (user.approved === 0 ? '\tWAITING FOR APPROVAL' : '') + (user.email_verified_at ? '' : '\tUNVERIFIED');
        io.out(`${user.email}\tcreated ${user.created_at}${status}`);
      }
      return 0;
    }

    // The support job's "Open the app", for whoever runs the instance: on a test copy that is the developer, who has no one else to ask.
    case 'open-app': {
      const id = positional[0] ?? '';
      if (!/^[A-Za-z0-9_-]{22}$/.test(id)) { io.err('open-app needs the app\'s id (its client_id, on the Clinic apps page)'); return 2; }
      const done = await openApp(store, id, new Date().toISOString());
      if (done === 'none') { io.err(`no app ${id}`); return 1; }
      if (done === 'declined') { io.err(`${id} was declined or closed: its owner changes it and it waits again`); return 1; }
      io.out(done === 'opened' ? `opened ${id}: people can sign in to it now` : `${id} is open already`);
      return 0;
    }

    // The support job's "Give it to an account", for an app whose developer's account was deleted (docs/integrations.md, "When its developer's account is deleted").
    case 'give-app': {
      const [id = '', email = ''] = positional;
      if (!/^[A-Za-z0-9_-]{22}$/.test(id) || !email) { io.err('give-app needs the app\'s id (its client_id) and the address of the account to give it to'); return 2; }
      const done = await giveApp(store, id, email, null, new Date().toISOString());
      if (done === 'none') { io.err(`no app ${id}`); return 1; }
      if (done === 'has developer') { io.err(`${id} has a developer: only an app whose developer's account was deleted is given`); return 1; }
      if (done === 'no account') { io.err(`no account of ${email} that can take it: it must exist, its address be confirmed and it not wait for approval`); return 1; }
      io.out(`gave ${id} to ${email}: it can change the app from its Clinic apps page now${getMailer().enabled ? ', and was told by mail' : ' (no mailer is set up, so tell them yourself)'}`);
      return 0;
    }

    // A month nobody paid before its subscription ended is not at the billing service any more: the operator has it paid by a link, and says so here.
    case 'clinic-month-paid': {
      const [id = ''] = positional;
      const b = await store.clinicBilling.get(id);
      if (!b?.month_unpaid) { io.err(`no month of an app ${id} is unpaid`); return 1; }
      await store.clinicBilling.settled(id);
      io.out(`noted: billing can be set up again for ${id}, from its developer's Clinic apps page`);
      return 0;
    }

    // Invented people for trying a clinic app on a test copy (docs/integrations.md). Refused on a real address: it opens a practice without review.
    case 'sandbox-people': {
      if (!isLocalInstance()) { io.err(`sandbox-people is for a test copy: SPINE_DOMAIN must be localhost or a name under .localhost or .test, not "${process.env.SPINE_DOMAIN}"`); return 1; }
      // The shell's address says nothing of the database it reaches (an operator's checkout, connected to the live one through a proxy): a database
      // with any account not under .test or .localhost is not a test copy's.
      if (!onlyTestPeople((await store.users.list()).map(u => u.email))) { io.err('sandbox-people is for a test copy, and this database has accounts that are not invented (not under .test or .localhost): nothing was made'); return 1; }
      const people = await makeSandboxPeople(store, new Date().toISOString());
      io.out('invented people for trying a clinic app; each chooses its own password at its first sign-in, and the vault is made then');
      for (const p of people) io.out(`${p.role}\t${p.email}\t${p.password ?? '(already here; password not shown again)'}`);
      return 0;
    }

    // Sends one short sentence to the embedding service and says what came back: whether the endpoint, project and
    // model are right, how many numbers, how long it took. Nothing of any document is sent.
    // A disk can change a stored byte and say nothing: each object is checked against the digest kept when it was stored (SECURITY.md S-159).
    case 'check-vault': {
      const { checkVault } = await import('./vault-check.js');
      const backupDir = objects().kind === 'filesystem' ? resolveBackupDir() : null;
      // `--server-stopped`: no write can be landing, so one that differs is not looked at again after a wait.
      const found = await checkVault({ backupDir, restore: flags.includes('--restore'), record: flags.includes('--record'), ...(flags.includes('--server-stopped') ? { settleMs: 0 } : {}) });
      for (const d of found.damaged) {
        const backup = d.backup === 'good' ? (d.restored ? 'put back from the backup' : 'the backup copy is good: run again with --restore') : d.backup === 'damaged' ? 'the backup copy is damaged too: the person uploads that file again' : 'no backup copy';
        io.out(`damaged: account ${d.account} object ${d.id}: ${backup}`);
      }
      for (const d of found.missing) io.out(`missing: account ${d.account} object ${d.id}: ${d.backup === 'good' ? (d.restored ? 'put back from the backup' : 'the backup copy is good: run again with --restore') : d.backup === 'damaged' ? 'the backup copy is damaged: the person uploads that file again' : 'no backup copy'}`);
      for (const d of found.disagree) io.out(`differs from its backup copy, no digest to tell which is right: account ${d.account} object ${d.id}`);
      io.out(`${found.checked} checked, ${found.damaged.length} damaged (${found.damaged.filter(d => d.restored).length} put back), ${found.missing.length} missing, ${found.unchecked} stored before digests were kept${flags.includes('--record') ? ` (${found.recorded} given one, agreeing with the backup)` : ' (--record gives one to those whose backup copy agrees)'}`);
      return [...found.damaged, ...found.missing].some(d => !d.restored) || found.disagree.length > 0 ? 1 : 0;
    }

    case 'check-embeddings': {
      const { getEmbedder } = await import('spine-core/embedding/index.js');
      const embedder = getEmbedder();
      if (!embedder.enabled) { io.err('embeddings are off (SPINE_EMBEDDINGS is none)'); return 1; }
      const started = Date.now();
      try {
        const [v] = await embedder.embed(['a short test sentence'], 'query');
        io.out(`ok: ${embedder.id}, ${v.length} numbers in ${Date.now() - started} ms`);
        return 0;
      } catch (err) {
        io.err(`failed: ${reasonOf(err)}`);
        // Most often the model is not one this endpoint serves: ask it which are.
        if (embedder.availableModels) {
          try {
            const served = await embedder.availableModels();
            io.err(served.length > 0
              ? `this endpoint serves these embedding models: ${served.join(', ')}. Set SPINE_EMBEDDING_MODEL to one of them.`
              : 'this endpoint lists no embedding models for this project.');
          } catch (listing) {
            io.err(`could not list the endpoint's models either: ${reasonOf(listing)}`);
          }
        }
        return 1;
      }
    }

    default:
      io.err(USAGE);
      return 2;
  }
}

async function readStdinLine(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk as Buffer);
    if (chunk.includes(10)) break;
  }
  return Buffer.concat(chunks).toString('utf8').split('\n')[0] ?? '';
}

// Only when executed directly, so importing this in a test does not run it.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  useAccountsStore(); // the operator's commands touch accounts only (SECURITY.md M-37)
  useModelProviders();
  const code = await runCli(process.argv.slice(2), {
    out: line => console.log(line),
    err: line => console.error(line),
    readPassword: readStdinLine,
  });
  process.exit(code);
}
