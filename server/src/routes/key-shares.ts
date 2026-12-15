import type { FastifyInstance, FastifyReply } from 'fastify';
import { randomBytes } from 'node:crypto';
import { logger } from 'spine-core/logger.js';
import { getAccountsStore } from 'spine-core/store/index.js';
import { appOfAssertion, fromItsServer } from '../apps/assertion.js';
import { countUse } from '../apps/usage.js';
import { windowCounter, type WindowLimit } from '../rate-limit.js';

/**
 * Spine's half of a patient's key (docs/clinic-backbone.md, "Patients who sign in without a key of their own"; SECURITY.md **M-62**), for an app whose
 * patients sign in with no key of their own (an email code). The app makes each patient's key from two halves: its own, from a secret it keeps in its
 * settings, and Spine's, 32 random bytes kept here under a label the app made up (from that secret, so it names nobody to Spine). Neither half makes the
 * key alone: a stolen copy of the app's settings and database opens nothing, and whoever holds the app's server asks here for each patient, at a pace
 * Spine bounds and counts, until the app's key is replaced. Only the app's server asks, proving itself with its own key; the share is never given to a
 * browser by Spine.
 */
const LABEL = /^[A-Za-z0-9_-]{16,128}$/;
const MINUTE = 60_000;
const HOUR = 3_600_000;
/** What one app may ask for: about one a patient's sign-in, with room for a busy clinic's morning, and far from all its patients at once. */
const PER_MINUTE: WindowLimit = { max: 120, windowMs: MINUTE };
const PER_HOUR: WindowLimit = { max: 2_000, windowMs: HOUR };

export async function keyShareRoutes(app: FastifyInstance): Promise<void> {
  const store = () => getAccountsStore();
  const asked = windowCounter('key shares asked by an app');
  const refuse = (reply: FastifyReply) =>
    reply.status(401).header('WWW-Authenticate', 'Bearer error="invalid_client"').send({ error: 'an assertion of an open app, signed with its key', code: 'invalid_client' });
  // An app that named its server's addresses is answered only there: its key, copied off that server, asks for nothing. Said in the server's log, since
  // a proof that holds from elsewhere is a key that left its server.
  const elsewhere = (reply: FastifyReply, appId: string) => {
    logger.warn('an app’s key asked for patients’ key shares from an address it did not name', { app: appId });
    return reply.status(403).send({ error: 'not from an address the app named for its server', code: 'address' });
  };

  // The share under a label, made the first time it is asked for: one call at each of a patient's sign-ins.
  app.post<{ Body: { label?: unknown } }>('/api/backbone/key-shares', { config: { rateLimit: { max: 600, timeWindow: '1 minute' } } }, async (req, reply) => {
    const a = await appOfAssertion(req, '/api/backbone/key-shares');
    if (!a) return refuse(reply);
    if (!fromItsServer(req, a)) return elsewhere(reply, a.id);
    const label = req.body?.label;
    if (typeof label !== 'string' || !LABEL.test(label)) return reply.status(400).send({ error: 'label: 16 to 128 characters of A-Z, a-z, 0-9, _ and -, made by the app so it names nobody', code: 'invalid' });
    if ((await asked.over(`app:${a.id}`, PER_MINUTE)) || (await asked.over(`app-hour:${a.id}`, PER_HOUR))) {
      // Said in the server's log too: an app asking past its pace may be one whose server is not its own any more.
      logger.warn('an app asked for more patients’ key shares than it may', { app: a.id });
      return reply.status(429).header('Retry-After', '60').send({ error: 'too many asked for; try again later', code: 'rate_limited' });
    }
    const kept = await store().backbone.keyShare(a.id, label, randomBytes(32).toString('base64url'), new Date().toISOString());
    await countUse(req.log, a.id, { key_shares: 1 });
    return reply.header('Cache-Control', 'no-store').send({ share: kept.share, made: kept.made });
  });

  // The share under a label goes: whatever was sealed to the key it made cannot be opened again, by the app or anyone (a patient erased, a key changed).
  app.post<{ Body: { label?: unknown } }>('/api/backbone/key-shares/forget', { config: { rateLimit: { max: 600, timeWindow: '1 minute' } } }, async (req, reply) => {
    const a = await appOfAssertion(req, '/api/backbone/key-shares/forget');
    if (!a) return refuse(reply);
    if (!fromItsServer(req, a)) return elsewhere(reply, a.id);
    const label = req.body?.label;
    if (typeof label !== 'string' || !LABEL.test(label)) return reply.status(400).send({ error: 'label: the one the share was made under', code: 'invalid' });
    // At the same pace as asking: whoever holds the app's key cannot forget every patient's at once, unseen.
    if ((await asked.over(`app:${a.id}`, PER_MINUTE)) || (await asked.over(`app-hour:${a.id}`, PER_HOUR))) {
      logger.warn('an app forgot more patients’ key shares than it may', { app: a.id });
      return reply.status(429).header('Retry-After', '60').send({ error: 'too many asked for; try again later', code: 'rate_limited' });
    }
    return reply.send({ forgotten: await store().backbone.dropKeyShare(a.id, label) });
  });
}
