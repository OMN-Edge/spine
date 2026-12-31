import type { FastifyInstance } from 'fastify';
import { getAccountsStore } from 'spine-core/store/index.js';
import { isSupportedLanguage } from 'spine-core/languages.js';
import { isTimeZone } from '../mail/when.js';
import { deleteAccount, wipeAccount } from '../identity/index.js';
import { accountDeletedMail, mailAfter, recordsErasedMail, securityChangeMail } from '../identity/index.js';
import { lifecycleMailStopped, resumeLifecycleMail, stopLifecycleMail } from '../lifecycle.js';
import { currentOperator } from '../operator.js';
import { HEALTH_CONSENT_VERSION, LEGAL_DOCS, TERMS_VERSION, consentNeeded, legalText, type LegalDoc } from '../legal.js';
import { requireAuth, requireRecentAuth } from 'spine-core/routes/middleware.js';
import { logger } from 'spine-core/logger.js';
import { subscriptionOpen } from 'spine-core/billing/plans.js';
import { subscriptionOf } from '../billing/subscription.js';
import { BillingHolds, holdsReply } from '../billing/leave.js';

export async function ownAccountRoutes(app: FastifyInstance) {
  // The texts a person agrees to. Public: they are read before an account exists.
  app.get<{ Params: { doc: string } }>('/api/legal/:doc', async (req, reply) => {
    const doc = req.params.doc as LegalDoc;
    const text = LEGAL_DOCS.includes(doc) ? legalText(doc, await currentOperator()) : null;
    if (!text) return reply.status(404).send({ error: 'not found' });
    return reply.header('Cache-Control', 'public, max-age=300').send({ doc, ...text });
  });

  // Agreeing, for an account that has not yet (the operator made it, or the texts changed). Two separate acts: the use of health data
  // and the terms, each given in full or not at all; nothing is recorded on a half answer.
  app.post<{ Body: { health_data?: unknown; terms?: unknown } }>('/api/account/consent', { preHandler: requireAuth }, async (req, reply) => {
    const user = await getAccountsStore().users.findById(req.userId);
    if (!user) return reply.status(401).send({ error: 'not authenticated' });
    const need = consentNeeded(user);
    const { health_data: health, terms } = req.body ?? {};
    if ((need.health && health !== true) || (need.terms && terms !== true)) {
      return reply.status(400).send({ error: 'consent to the use of your health data and acceptance of the terms are both needed, and given separately' });
    }
    await getAccountsStore().users.recordConsent(req.userId, { healthVersion: HEALTH_CONSENT_VERSION, termsVersion: TERMS_VERSION }, new Date().toISOString());
    return reply.send({ ok: true });
  });

  // Whether an emailed link may recover the account (SECURITY.md S-38). On unless the owner turns it off. Off, no recovery mail is sent and a
  // link cannot start the records over or replace the keys without the recovery kit's signature, so it can only be turned off once the vault has
  // the verifier that signature is checked against: off before that would leave the kit with nothing to prove.
  app.put<{ Body: { enabled?: unknown } }>('/api/account/email-recovery', { preHandler: [requireAuth, requireRecentAuth, app.rateLimit({ max: 10, timeWindow: '10 minutes' })] }, async (req, reply) => {
    const enabled = req.body?.enabled;
    if (typeof enabled !== 'boolean') return reply.status(400).send({ error: 'enabled must be true or false' });
    const store = getAccountsStore();
    const user = await store.users.findById(req.userId);
    if (!user) return reply.status(401).send({ error: 'not authenticated' });
    if (!enabled && !(await store.vault.getKeys(req.userId))?.reset_verifier) {
      return reply.status(409).send({ error: 'this vault has no reset verifier, so it cannot be recovered with the recovery kit alone', code: 'verifier_missing' });
    }
    await store.users.setEmailRecovery(req.userId, enabled);
    mailAfter(user.id, securityChangeMail(user, enabled ? 'emailRecoveryOn' : 'emailRecoveryOff', new Date().toISOString()), 'email recovery setting');
    req.log.info({ userId: req.userId, enabled }, 'email recovery setting changed');
    return reply.send({ ok: true, email_recovery: enabled });
  });

  // The language the account's mail is written in and its screens start in (one of the languages documents are translated into). Not a
  // security setting, so it asks for no recent sign-in and sends no mail; null clears it.
  // Spine's notes about using it (the occasional note and the summary before a trial ends): stopped from a mail's link, turned on or off again here.
  app.get('/api/account/notes', { preHandler: requireAuth }, async (req, reply) =>
    reply.header('Cache-Control', 'no-store').send({ on: !(await lifecycleMailStopped(getAccountsStore(), req.userId)) }));
  app.put<{ Body: { on?: unknown } }>('/api/account/notes', { preHandler: [requireAuth, app.rateLimit({ max: 30, timeWindow: '10 minutes' })] }, async (req, reply) => {
    if (typeof req.body?.on !== 'boolean') return reply.status(400).send({ error: 'on must be true or false' });
    if (req.body.on) await resumeLifecycleMail(getAccountsStore(), req.userId);
    else await stopLifecycleMail(getAccountsStore(), req.userId);
    return reply.send({ on: req.body.on });
  });

  app.put<{ Body: { language?: unknown } }>('/api/account/language', { preHandler: [requireAuth, app.rateLimit({ max: 30, timeWindow: '10 minutes' })] }, async (req, reply) => {
    const language = req.body?.language;
    if (language !== null && !isSupportedLanguage(language)) return reply.status(400).send({ error: 'language must be a supported language code, or null' });
    await getAccountsStore().users.setLanguage(req.userId, language);
    return reply.send({ ok: true, language });
  });

  // The time zone the browser reports, so a mail says a time as the reader's clock does (a new sign-in at 16:05, not 14:05 UTC). Not a
  // security setting either; anything Intl does not know as a zone is refused, and null clears it.
  // The account holder's own name: the app sends the name of the one person in the records marked as them ("Me") when it is saved, and null for none.
  // It is shown to those the account invites or shares a plan with, in its mail and to the operator, in place of the address (docs/legal/privacy.md).
  app.put<{ Body: { name?: unknown } }>('/api/account/name', { preHandler: [requireAuth, app.rateLimit({ max: 30, timeWindow: '10 minutes' })] }, async (req, reply) => {
    const raw = req.body?.name;
    const name = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : raw;
    if (name !== null && (typeof name !== 'string' || name.length === 0 || name.length > 80 || /[\u0000-\u001f<>]/.test(name))) return reply.status(400).send({ error: 'name must be 1 to 80 characters, or null' });
    await getAccountsStore().users.setDisplayName(req.userId, name);
    return reply.send({ ok: true, name });
  });

  app.put<{ Body: { time_zone?: unknown } }>('/api/account/time-zone', { preHandler: [requireAuth, app.rateLimit({ max: 30, timeWindow: '10 minutes' })] }, async (req, reply) => {
    const zone = req.body?.time_zone;
    if (zone !== null && !isTimeZone(zone)) return reply.status(400).send({ error: 'time_zone must be an IANA time zone, or null' });
    await getAccountsStore().users.setTimeZone(req.userId, zone);
    return reply.send({ ok: true, time_zone: zone });
  });

  // Leaving (GDPR Art. 17, FR-EXP-02): the account, its records and the files, at once. Asks for the password again and for the
  // address typed out, so a stolen session cookie cannot do it in one request and a slip of the finger cannot do it at all.
  app.post<{ Body: { confirm?: unknown } }>('/api/account/delete', { preHandler: [requireAuth, requireRecentAuth] }, async (req, reply) => {
    const user = await getAccountsStore().users.findById(req.userId);
    if (!user) return reply.status(401).send({ error: 'not authenticated' });
    if (typeof req.body?.confirm !== 'string' || req.body.confirm.trim().toLowerCase() !== user.email.toLowerCase()) {
      return reply.status(400).send({ error: 'type your email address to confirm' });
    }
    // A plan that renews is stopped by the person first, knowingly: leaving ends it that day, and nothing of what was paid is given back.
    const sub = await subscriptionOf(getAccountsStore(), req.userId);
    if (sub && sub.kind !== 'granted' && !sub.cancel_scheduled && subscriptionOpen(sub, new Date())) {
      return reply.status(409).send({ error: 'cancel the plan first (on the account page), then delete the account', code: 'subscription_active' });
    }
    const farewell = accountDeletedMail(user, new Date().toISOString());
    let summary: Awaited<ReturnType<typeof deleteAccount>>;
    try { summary = await deleteAccount(req.userId); } catch (err) {
      if (!(err instanceof BillingHolds)) throw err;
      const { status, body } = holdsReply(err);
      return reply.status(status).send(body);
    }
    logger.info('an account was deleted by its owner', { objects: summary.objects });
    mailAfter(req.userId, farewell, 'account deleted');
    await req.session.destroy();
    return reply.send({ deleted: true, ...summary });
  });

  // Starting over: every record, file and share go, the account stays with its password, its vault's keys and its sign-in methods
  // (`wipeAccount`). Asked for as a deletion is, because nothing of it can be brought back; every device is signed out, this one too, and
  // the next sign-in is with the same password, to an empty archive. The owner is told by mail.
  app.post<{ Body: { confirm?: unknown } }>('/api/account/wipe', { preHandler: [requireAuth, requireRecentAuth] }, async (req, reply) => {
    const user = await getAccountsStore().users.findById(req.userId);
    if (!user) return reply.status(401).send({ error: 'not authenticated' });
    if (typeof req.body?.confirm !== 'string' || req.body.confirm.trim().toLowerCase() !== user.email.toLowerCase()) {
      return reply.status(400).send({ error: 'type your email address to confirm' });
    }
    const summary = await wipeAccount(req.userId);
    logger.info('an account was wiped by its owner', { objects: summary.objects });
    mailAfter(user.id, recordsErasedMail(user, 'wiped', new Date().toISOString()), 'wipe');
    await req.session.destroy();
    return reply.send({ wiped: true, ...summary });
  });
}
