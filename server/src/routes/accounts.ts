import { loadBillingConfig } from '../billing/config.js';
import { HEALTH_CONSENT_VERSION, TERMS_VERSION } from '../legal.js';
import { currentOperator } from '../operator.js';
import { operatorContact } from '../mail/layout.js';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { v4 as uuidv4 } from 'uuid';
import { getAccountsStore } from 'spine-core/store/index.js';
import { isSupportedLanguage } from 'spine-core/languages.js';
import { getMailer, type MailMessage } from '../mail/index.js';
import {
  checkPasswordPolicy,
  hashPassword,
  isPlausibleEmail,
  normaliseEmail,
} from '../identity/index.js';
import {
  RESET_TTL_MS,
  VERIFY_TTL_MS,
  issueUserToken,
  resetLink,
  resetMail,
  verificationLink,
  verificationMail,
} from '../identity/index.js';
import { hashUserToken } from '../identity/index.js';
import { windowLimiter, type WindowLimit } from '../rate-limit.js';
import { loadInstanceKind, loadRegistrationMode, type InstanceKind, type RegistrationMode } from '../config.js';
import { AUTH_VALUE, parseKdfParams, parseVaultKeys } from '../vault-keys.js';
import type { VaultKeys } from 'spine-core/store/types.js';
import { resetMessage, verifyResetProof } from '../reset-proof.js';
import { removeAllObjects } from '../vault-files.js';
import { checkSecondFactor, hasSecondFactor } from '../identity/index.js';
import { mailAfter, recordsErasedMail, securityChangeMail } from '../identity/index.js';
import { grantInvitation } from '../plans/invitations.js';
import { INSTANCE, instanceCostKey } from '../plans/cost.js';
import { sendWelcome, stopLifecycleMail, userOfUnsubscribeToken } from '../lifecycle.js';
import { logFailure } from '../failure.js';

/**
 * Signup, address verification and password recovery (SECURITY.md M-6, M-11).
 *
 * Every one of these is public, so every one is rate limited twice: per source
 * address, and per email address — the second so that the endpoint cannot be used
 * to flood somebody's inbox. And none of them can be used to find out which
 * addresses have accounts: an unknown and a known address get the same answer, in
 * about the same time, because the mail is sent after the response.
 */
export interface AccountRouteOptions {
  registration?: RegistrationMode;
  instance?: InstanceKind;
  perSource?: { max: number; timeWindow: string | number };
  perAddress?: WindowLimit;
  /** Mails the instance sends an hour to addresses that are not its signed-in accounts (a sign-up's, a resend, a reset), all sources together; default `SPINE_MAIL_MAX_PER_HOUR` or 120 (S-51). */
  mailPerHour?: number;
  /** New sign-ups an hour, all sources together; default `SPINE_SIGNUPS_MAX_PER_HOUR` or 60 (S-51). */
  signupsPerHour?: number;
  /** Attempts at one reset link in ten minutes, wrong second-factor codes included. */
  resetCodeAttempts?: number;
}

const DEFAULT_PER_SOURCE = { max: 10, timeWindow: '10 minutes' };
const DEFAULT_PER_ADDRESS: WindowLimit = { max: 3, windowMs: 60 * 60 * 1000 };
const RESET_CODE_ATTEMPTS = 5;
const RESET_CODE_WINDOW_MS = 10 * 60 * 1000;

/**
 * The answer for every request that names an address, whether or not it has an account. Each answer here carries a `code` beside its English
 * words: the page says its own sentence for a code, in the reader's language, and shows the server's words nowhere (the words are for the
 * log, the command line and a client that is not the page).
 */
const GENERIC = {
  ok: true,
  code: 'sent',
  message: 'If that address can receive mail, a link is on its way. Nothing after a few minutes? Request another.',
};

/** The answer to a sign-up under `approval`: the same whether or not the address already has an account. */
const WAITING = {
  ok: true,
  pending: true,
  code: 'waiting',
  message: 'Your account request is in. It can be used once the administrator has approved it.',
};

const INVALID_LINK = { error: 'this link is invalid or has expired', code: 'invalid_link' };

/** Where sign-ups come from that the loops and the channels of the marketing plan are meant to bring (a shared page, a card, an invitation, a post). A count a day, never a person: a link ends in `?ref=reddit`. */
const SIGNUP_REFS = new Set(['share', 'card', 'invite', 'doctors', 'reddit', 'hn', 'producthunt', 'linkedin', 'diaspora', 'youtube', 'partner']);
async function countSignup(ref: unknown): Promise<void> {
  try {
    const day = new Date().toISOString().slice(0, 10);
    await getAccountsStore().metrics.bump('signup', day);
    if (typeof ref === 'string' && SIGNUP_REFS.has(ref)) await getAccountsStore().metrics.bump(`signup_from_${ref}`, day);
  } catch {
    // a count is never worth a failed sign-up
  }
}

/**
 * A sign-up for an address that has one waiting to be confirmed (S-98): it changes nothing until its own link is used, and then the account is this one's. So
 * someone who signed up first with an address that is not theirs does not choose the password of the person whose it is.
 */
interface WaitingSignup { passwordHash: string; keys: VaultKeys | null; language: string | null; at: string }

/** The address in a request's body; nothing that is not text is one, or it would be read as an address and counted as none (S-100). */
const emailIn = (req: FastifyRequest): string => {
  const email = (req.body as { email?: unknown } | undefined)?.email;
  return typeof email === 'string' ? normaliseEmail(email) : '';
};

/** A stop link this server did not sign: cut short, or not one of ours. */
const NOT_A_STOP_LINK = { error: 'this link is incomplete', code: 'invalid_link' } as const;

export async function accountRoutes(app: FastifyInstance, opts: AccountRouteOptions = {}) {
  const registration = opts.registration ?? loadRegistrationMode();
  const instance = opts.instance ?? loadInstanceKind();
  const perSource = app.rateLimit({ ...DEFAULT_PER_SOURCE, ...opts.perSource });
  const perAddress = windowLimiter(
    { ...DEFAULT_PER_ADDRESS, ...opts.perAddress },
    req => emailIn(req) || null,
    'too many requests for this address, try again later',
    'account address',
  );

  // In all, as login has: each source and each address is limited, but a spread of them made the instance send mail to as many strangers as
  // there were sources, at its provider's cost and reputation, and take as many sign-ups (S-51). The per-source limit runs first.
  const hour = 60 * 60 * 1000;
  const whole = (raw: string | undefined, fallback: number) => (Number.isInteger(Number(raw)) && Number(raw) > 0 && (raw ?? '').trim() !== '' ? Number(raw) : fallback);
  const mailCap = windowLimiter({ max: opts.mailPerHour ?? whole(process.env.SPINE_MAIL_MAX_PER_HOUR, 120), windowMs: hour }, () => 'instance', 'too many requests just now, try again later', 'account mail cap');
  const signupCap = windowLimiter({ max: opts.signupsPerHour ?? whole(process.env.SPINE_SIGNUPS_MAX_PER_HOUR, 60), windowMs: hour }, () => 'instance', 'too many sign-ups just now, try again later', 'sign-up cap');

  /**
   * After the response, so how long the mail provider takes does not depend on
   * whether the address exists. A failure is logged; the user's recourse is to
   * request another, which is what the generic answer tells them.
   */
  const sendLater = (req: FastifyRequest, userId: string, message: MailMessage, what: string) => {
    void getMailer()
      .send(message)
      .catch(err => {
        // The error carries a status, never the message — which holds a live link.
        req.log.error({ userId, err: err instanceof Error ? err.message : String(err) }, `could not send ${what} mail`);
      });
  };

  /** Whether this month's estimated AI cost, all accounts together, has reached `SPINE_AI_CEILING_EUR` (unset: never). One count is read, and only after the limits on sign-ups have passed. */
  const aiCeilingReached = async (): Promise<boolean> => {
    const limit = Number(process.env.SPINE_AI_CEILING_EUR);
    if (!(limit > 0)) return false;
    const spent = await getAccountsStore().usage.aiUsed(INSTANCE, instanceCostKey(new Date().toISOString().slice(0, 7)));
    return spent / 1e6 >= limit;
  };

  // What the sign-in page needs to know before anyone is signed in.
  app.get('/api/auth/options', async (_req, reply) => {
    return reply.send({ registration, recovery: getMailer().enabled, instance, billing: loadBillingConfig().enabled, waitlist: (process.env.SPINE_WAITLIST ?? 'off') === 'on', operator: await currentOperator(), contact: operatorContact() });
  });

  if (registration === 'open' || registration === 'approval') {
    app.post<{ Body: { email?: string; password?: string; auth_value?: string; keys?: unknown; consent_health_data?: unknown; accept_terms?: unknown; ref?: unknown; by?: unknown; language?: unknown } }>(
      '/api/auth/register',
      { preHandler: [perSource, perAddress, mailCap, signupCap] },
      async (req, reply) => {
        const { email, password, consent_health_data: health, accept_terms: terms } = req.body ?? {};
        // At the monthly ceiling on what the instance may spend on AI, new accounts wait: each comes with a trial, and a flood or a farm of sign-ups is what adds them (docs/open-registration.md).
        if (registration === 'open' && (await aiCeilingReached())) return reply.status(503).send({ error: 'Spine is not taking new accounts just now. Please try again later.', code: 'signups_paused' });
        // With a vault the device sends the value it derived from the password, and the keys it made; the server never sees the password.
        const vault = req.body?.auth_value !== undefined || req.body?.keys !== undefined;
        const keys = vault ? parseVaultKeys(req.body?.keys) : null;
        if (vault && (!keys || typeof req.body?.auth_value !== 'string' || !AUTH_VALUE.test(req.body.auth_value))) {
          return reply.status(400).send({ error: 'the keys are not in the expected form', code: 'invalid_keys' });
        }
        const address = typeof email === 'string' ? normaliseEmail(email) : '';
        if (!isPlausibleEmail(address)) {
          return reply.status(400).send({ error: 'a valid email address is required', code: 'invalid_email' });
        }
        // The language the page was in, so the first mail (the one that confirms the address) is written in it; anything else is left unset.
        const language = isSupportedLanguage(req.body?.language) ? req.body.language : null;
        // Two separate acts, each ticked by the person (GDPR Art. 9(2)(a) and Art. 7): consent to the use of health data is not
        // folded into accepting the terms, and an account is not made on a half answer.
        if (health !== true || terms !== true) {
          return reply.status(400).send({ error: 'consent to the use of your health data and acceptance of the terms are both needed, and given separately', code: 'consent_needed' });
        }
        // A vault's password is checked on the device, where it is typed; what arrives here is a derived value.
        const problem = vault ? null : checkPasswordPolicy(password, { email: address });
        if (problem) return reply.status(400).send({ error: problem, code: 'password_policy' });

        const store = getAccountsStore();
        const waits = registration === 'approval';
        const verifyByMail = !waits || getMailer().enabled;
        // Hashed whether or not the address is taken, so both cost the same.
        const passwordHash = await hashPassword((vault ? req.body?.auth_value : password) as string);

        const known = await store.users.findByEmail(address);
        if (known && !known.email_verified_at && getMailer().enabled) {
          const signup = JSON.stringify({ passwordHash, keys, language, at: new Date().toISOString() } satisfies WaitingSignup);
          const token = await issueUserToken(known.id, 'verify', VERIFY_TTL_MS, signup);
          sendLater(req, known.id, verificationMail({ email: address, language }, verificationLink(token)), 'verification');
        } else if (!known) {
          const id = uuidv4();
          try {
            const createdAt = new Date().toISOString();
            await store.transaction(async tx => {
              await tx.users.create({
                id,
                email: address,
                passwordHash,
                createdAt,
                // Holds nothing and gets no session until confirmed. Under `approval` with no mailer there is nothing to confirm by:
                // the administrator's approval stands for it, so mail stays optional there.
                verifiedAt: verifyByMail ? null : createdAt,
                approved: !waits,
                language,
                consent: { healthVersion: HEALTH_CONSENT_VERSION, termsVersion: TERMS_VERSION },
              });
              if (keys) await tx.vault.putKeys(id, keys, createdAt);
            });
            await countSignup(req.body?.ref);
            // A link of an account that invited them: they get their pages, and who invited them is kept until they buy a plan (`plans/invitations.ts`).
            if (req.body?.by !== undefined) await grantInvitation(store, req.body.by, id).catch(logFailure('granting an invitation\'s pages', { account: id }));
            if (verifyByMail) {
              const token = await issueUserToken(id, 'verify', VERIFY_TTL_MS);
              sendLater(req, id, verificationMail({ email: address, language }, verificationLink(token)), 'verification');
            }
          } catch (err) {
            // Two requests for one new address can race to the unique index. The
            // loser is an existing address; either way the answer is the same.
            if (!/UNIQUE/i.test(String(err))) throw err;
          }
        }

        return reply.send(waits ? WAITING : GENERIC);
      },
    );
  }

  app.post<{ Body: { token?: string } }>(
    '/api/auth/verify',
    { preHandler: [perSource] },
    async (req, reply) => {
      const { token } = req.body ?? {};
      if (typeof token !== 'string' || !token) return reply.status(400).send(INVALID_LINK);

      const store = getAccountsStore();
      const now = new Date().toISOString();
      const waited = await store.users.signupOf(hashUserToken(token));
      const userId = await store.users.consumeToken(hashUserToken(token), 'verify', now);
      if (!userId) return reply.status(400).send(INVALID_LINK);

      if (waited) {
        // An account that is confirmed already is somebody's: a sign-up that waited does not change it.
        if ((await store.users.findById(userId))?.email_verified_at) return reply.status(400).send(INVALID_LINK);
        const signup = JSON.parse(waited) as WaitingSignup;
        await store.transaction(async tx => {
          await tx.users.setPassword(userId, signup.passwordHash);
          await tx.vault.erase(userId);
          if (signup.keys) await tx.vault.putKeys(userId, signup.keys, now);
          await tx.users.recordConsent(userId, { healthVersion: HEALTH_CONSENT_VERSION, termsVersion: TERMS_VERSION }, signup.at);
          await tx.users.setLanguage(userId, signup.language);
          await tx.users.markVerified(userId, now);
        });
      }
      await store.users.markVerified(userId, now);
      await store.users.invalidateTokens(userId, 'verify');
      req.log.info({ userId }, 'email verified');
      // The welcome, with the first step; a mail that cannot be sent never fails the confirmation.
      await sendWelcome(store, userId).catch(err => req.log.warn({ err: err instanceof Error ? err.message : String(err) }, 'the welcome could not be sent'));
      // Under `approval` the address is confirmed and the account still waits: the page must not say "sign in" to someone who cannot yet.
      // Said only to whoever holds the link, which is the mailbox the account was asked for.
      const waiting = (await store.users.findById(userId))?.approved === 0;
      return reply.send(waiting ? { ok: true, waiting: true } : { ok: true });
    },
  );

  // The link in a reminder or a trial mail: stops those, and only those (account mail is not one of them). The token is the account and a signature only this
  // server can make, so it works signed in or not. One this server did not sign (a link cut short in a mail program) is refused, so the page never says the mails
  // stopped when nothing was done; a signed one for an account that is gone is answered as a good one.
  app.post<{ Body: { token?: unknown } }>(
    '/api/mail/unsubscribe',
    { preHandler: [perSource] },
    async (req, reply) => {
      const userId = userOfUnsubscribeToken(req.body?.token);
      if (!userId) return reply.status(400).send(NOT_A_STOP_LINK);
      await stopLifecycleMail(getAccountsStore(), userId);
      return reply.send({ ok: true });
    },
  );

  // The same, from the mail program's own "unsubscribe" (RFC 8058: a POST of `List-Unsubscribe=One-Click`, which is all it sends). The token is in the path,
  // so it reaches the request log; all it can do is stop these two mails for that account, which the account turns on again from its page. The body is not
  // read: a form type is accepted here and nowhere else.
  app.register(async scope => {
    scope.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 1024 }, (_req, _body, done) => done(null, {}));
    scope.post<{ Params: { token: string } }>('/api/mail/unsubscribe/:token', { preHandler: [perSource] }, async (req, reply) => {
      const userId = userOfUnsubscribeToken(req.params.token);
      if (!userId) return reply.status(400).send(NOT_A_STOP_LINK);
      await stopLifecycleMail(getAccountsStore(), userId);
      return reply.send({ ok: true });
    });
  });

  // `salt` is the one of the keys the page signed up with (the server's own name for a sign-up, no secret): the link sent again is that sign-up's.
  app.post<{ Body: { email?: string; salt?: unknown } }>(
    '/api/auth/resend-verification',
    { preHandler: [perSource, perAddress, mailCap] },
    async (req, reply) => {
      const address = emailIn(req);
      const user = isPlausibleEmail(address) ? await getAccountsStore().users.findByEmail(address) : null;

      if (user && !user.email_verified_at && getMailer().enabled) {
        const salt = req.body?.salt;
        const signup = typeof salt === 'string' ? (await getAccountsStore().users.signups(user.id)).find(s => (JSON.parse(s) as WaitingSignup).keys?.kdf_salt === salt) : undefined;
        const token = await issueUserToken(user.id, 'verify', VERIFY_TTL_MS, signup ?? null);
        sendLater(req, user.id, verificationMail(user.email, verificationLink(token)), 'verification');
      }
      return reply.send(GENERIC);
    },
  );

  app.post<{ Body: { email?: string } }>(
    '/api/auth/forgot',
    { preHandler: [perSource, perAddress, mailCap] },
    async (req, reply) => {
      // Without a mailer there is nothing to send; the operator issues the link.
      if (!getMailer().enabled) {
        return reply.status(404).send({ error: 'password recovery by email is not enabled', code: 'recovery_off' });
      }

      const address = emailIn(req);
      const user = isPlausibleEmail(address) ? await getAccountsStore().users.findByEmail(address) : null;

      // An owner who turned off recovery by email gets no mail, and the same answer as anyone (S-38).
      if (user && user.email_recovery !== 0) {
        const token = await issueUserToken(user.id, 'reset', RESET_TTL_MS);
        sendLater(req, user.id, resetMail(user, resetLink(token)), 'reset');
      }
      return reply.send(GENERIC);
    },
  );

  // The recovery-wrapped key of the account a reset link is for, so the device can open it with the recovery kit and wrap it again under
  // a new master key. The link is not spent: the next call spends it. Sealed, so it is no use without the kit.
  app.post<{ Body: { token?: string } }>(
    '/api/auth/reset/keys',
    { preHandler: [perSource] },
    async (req, reply) => {
      const { token } = req.body ?? {};
      if (typeof token !== 'string' || !token) return reply.status(400).send(INVALID_LINK);
      const store = getAccountsStore();
      const userId = await store.users.peekToken(hashUserToken(token), 'reset', new Date().toISOString());
      if (!userId) return reply.status(400).send(INVALID_LINK);
      const k = await store.vault.getKeys(userId);
      // Whether the reset will ask for a code, so the page can ask before the person has made new keys.
      const second_factor = await hasSecondFactor(userId);
      const email_recovery = (await store.users.findById(userId))?.email_recovery !== 0;
      if (!k) return reply.send({ vault: false, second_factor, email_recovery });
      return reply.send({ vault: true, second_factor, email_recovery, wrapped_by_recovery: k.wrapped_by_recovery, public_key: k.public_key, wrapped_private_key: k.wrapped_private_key, kdf_params: JSON.parse(k.kdf_params) });
    },
  );

  // `erase` is the person's choice to go on without the kit: the sealed records could never be opened again, so they are removed and the
  // account starts with an empty vault. Without it, `keys` must hold the same account key the recovery kit opened.
  // A reset replaces the keys the records open with, and the link is only the mailbox's word, so an account with a second factor is asked for
  // it here too (S-38). A code is a few digits: attempts are counted per link, so holding the link is not a way to try them all.
  const perLink = windowLimiter(
    { max: opts.resetCodeAttempts ?? RESET_CODE_ATTEMPTS, windowMs: RESET_CODE_WINDOW_MS },
    (req: FastifyRequest) => {
      const token = (req.body as { token?: unknown } | undefined)?.token;
      return typeof token === 'string' && token ? hashUserToken(token) : null;
    },
    'too many attempts, try again later',
    'reset code attempts',
  );
  app.post<{ Body: { token?: string; password?: string; auth_value?: string; keys?: unknown; erase?: unknown; code?: unknown; proof?: unknown } }>(
    '/api/auth/reset',
    { preHandler: [perSource, perLink] },
    async (req, reply) => {
      const { token, password } = req.body ?? {};
      if (typeof token !== 'string' || !token) return reply.status(400).send(INVALID_LINK);

      const store = getAccountsStore();
      const vault = req.body?.auth_value !== undefined || req.body?.keys !== undefined;
      const keys = vault ? parseVaultKeys(req.body?.keys) : null;
      if (vault && (!keys || typeof req.body?.auth_value !== 'string' || !AUTH_VALUE.test(req.body.auth_value))) {
        return reply.status(400).send({ error: 'the keys are not in the expected form', code: 'invalid_keys' });
      }

      // Checked before the token is spent, so a bad request does not use up the link.
      if (!vault) {
        const problem = checkPasswordPolicy(password);
        if (problem) return reply.status(400).send({ error: problem, code: 'password_policy' });
        const owner = await store.users.peekToken(hashUserToken(token), 'reset', new Date().toISOString());
        // A password this server knows would sit beside keys it cannot open: an account with a vault is reset with a vault's keys.
        if (owner && (await store.vault.getKeys(owner))) return reply.status(400).send({ error: 'this account has a vault: reset it from the page, with your recovery kit', code: 'recovery_proof_required' });
      }

      // Whose link it is, without spending it: what follows is checked first, so a refusal leaves it good for the owner.
      const holder = await store.users.peekToken(hashUserToken(token), 'reset', new Date().toISOString());

      // The owner turned off recovery by email: a link cannot start the records over. It can still carry a reset signed with the recovery kit,
      // which is checked below (S-38).
      if (holder && req.body?.erase === true && (await store.users.findById(holder))?.email_recovery === 0) {
        return reply.status(403).send({ error: 'recovery by email is turned off for this account', code: 'email_recovery_off' });
      }

      // The second factor. A code is spent when it is right (a step or a recovery code is used once), and the check is after what could fail on
      // shape, so a bad request does not use one up.
      if (holder && (await hasSecondFactor(holder))) {
        const code = req.body?.code;
        if (typeof code !== 'string' || !code || code.length > 64) return reply.status(401).send({ error: 'a code from your authenticator or a recovery code is needed', code: 'second_factor_required' });
        if (!(await checkSecondFactor({ id: holder }, code))) {
          req.log.warn({ ip: req.ip, userId: holder }, 'failed second factor on a reset');
          return reply.status(401).send({ error: 'incorrect code', code: 'second_factor_required' });
        }
      }

      // The recovery kit, before the link is spent. The link is the mailbox's word and the server cannot open what the kit opens, so a vault with a
      // verifier is replaced only by a request signed for it, over this link and these keys (S-38). Starting over without the kit cannot be
      // signed for and is not asked to (an owner who wants it refused turns off recovery by email, above); a vault with no verifier is refused here, since it has no key to prove the kit against.
      if (holder && keys && req.body?.erase !== true) {
        const verifier = (await store.vault.getKeys(holder))?.reset_verifier;
        const params = parseKdfParams(keys.kdf_params);
        // A vault with no verifier (one from before them) is not reset by the link alone any more: it has no key to prove the kit against.
        if (!verifier || !(params && verifyResetProof(verifier, resetMessage(token, req.body?.auth_value as string, keys, params), req.body?.proof))) {
          req.log.warn({ ip: req.ip, userId: holder }, 'reset without the recovery kit refused');
          return reply.status(401).send({ error: 'this reset needs your recovery kit', code: 'recovery_proof_required' });
        }
      }

      const now = new Date().toISOString();
      const userId = await store.users.consumeToken(hashUserToken(token), 'reset', now);
      if (!userId) return reply.status(400).send(INVALID_LINK);

      // setPassword bumps auth_version, which ends every session of this user.
      await store.users.setPassword(userId, await hashPassword((vault ? req.body?.auth_value : password) as string));
      // A passkey is a way in of its own, and one somebody else added would outlive the reset that was to put them out (S-97).
      await store.users.removePasskeys(userId);
      // An account with no vault starts one by the same step, with nothing to erase.
      let erased = false;
      if (keys) {
        const had = await store.vault.getKeys(userId);
        if (had && req.body?.erase === true) {
          erased = true;
          await store.vault.erase(userId);
          await removeAllObjects(userId);
          await store.vault.putKeys(userId, keys, now);
        } else if (had) {
          await store.vault.replaceKeys(userId, keys, now);
        } else {
          await store.vault.putKeys(userId, keys, now);
        }
      }
      // Receiving the link proves the mailbox is theirs.
      await store.users.markVerified(userId, now);
      await store.users.invalidateTokens(userId, 'reset');
      await store.users.invalidateTokens(userId, 'verify');
      await store.sessions.revokeExcept(userId, null);

      // Said to the address, so a reset the owner did not make is seen (S-38); what the reset did, never anything about the records.
      const owner = await store.users.findById(userId);
      if (owner) {
        mailAfter(req, userId, erased ? recordsErasedMail(owner, 'resetByLink', now) : securityChangeMail(owner, 'resetByLink', now), 'reset');
      }

      req.log.info({ userId, erased }, 'password reset by link');
      return reply.send({ ok: true });
    },
  );
}
