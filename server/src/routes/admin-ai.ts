import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { getAccountsStore } from 'spine-core/store/index.js';
import { logger } from 'spine-core/logger.js';
import { requireAuth, requireRecentAuth } from 'spine-core/routes/middleware.js';
import { PROVIDERS, MODEL_ID, clearModel, isProvider, saveModel, storedModels } from '../relay/ai-models.js';
import { askRelay } from '../relay/ask.js';
import { forgetChecks } from '../admin-checklist.js';
import { changeModelPrice } from '../plans/fair-use-admin.js';
import { fairUseView, syncFairUse } from '../plans/fair-use.js';
import { lastFetch, priceInUse, refreshPrices, differing } from '../plans/price-watch.js';

/**
 * The AI page of the operator (`web/src/components/AdminAi.tsx`), for an administrator only: which model each provider answers with, and what each model costs. A model is saved only
 * after the relay says its provider is configured (the key, the project, the region) and accepts a call for it: the relay alone holds those, so it is asked (`relay/ask.ts`). Which provider
 * the relay calls is the deployment's, not this page's. Prices are read from the providers' public pages and **proposed**: one is applied by an administrator, never by itself.
 */
export async function adminAiRoutes(app: FastifyInstance, onlyAdmins: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>) {
  const store = () => getAccountsStore();

  /** Everything the page shows. */
  async function view() {
    await syncFairUse(store());
    const chosen = await storedModels(store());
    const running = await askRelay(null);
    const fetched = await lastFetch(store());
    const prices = fairUseView().effective.prices;
    return {
      providers: PROVIDERS.map(p => ({ id: p.id, label: p.label, suggestions: p.suggestions, model: chosen[p.id] ?? null, running: !!running && running.provider === p.id })),
      relay: running ? { provider: running.provider ?? null, model: running.model ?? null, environment_model: running.environment_model ?? null, chosen: running.chosen === true } : null,
      prices: {
        default: { input: prices.inputPerMillionEur, output: prices.outputPerMillionEur },
        models: Object.entries(prices.models).map(([model, p]) => ({ model, input: p.inputPerMillionEur, output: p.outputPerMillionEur })),
        fetched_at: fetched?.at ?? null,
        problems: fetched?.problems ?? [],
        proposals: differing(fetched?.proposals ?? []).map(p => ({ ...p, current: priceInUse(p.model) })),
      },
    };
  }

  app.get('/api/admin/ai', { preHandler: [requireAuth, onlyAdmins] }, async (_req, reply) => reply.header('Cache-Control', 'no-store').send(await view()));

  // Chooses the model for a provider (or, with null, goes back to the environment's). Saved only if the relay checks out: the answer says why not.
  app.put<{ Body: { provider?: unknown; model?: unknown } }>('/api/admin/ai/model', { preHandler: [requireAuth, onlyAdmins, requireRecentAuth], config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { provider, model } = req.body ?? {};
    if (!isProvider(provider)) return reply.status(400).send({ error: 'not a provider Spine can call' });
    if (model === null || model === '') {
      await clearModel(store(), provider);
      forgetChecks('ai');
      logger.info('a provider’s model was set back to the environment’s', { event: 'ai_model_change', provider, account: req.userId });
      return reply.send({ check: null, ...(await view()) });
    }
    if (typeof model !== 'string' || !MODEL_ID.test(model)) return reply.status(400).send({ error: 'that is not a model id (letters, digits and . _ : @ / -)' });
    const check = await askRelay({ provider, model });
    if (!check) return reply.status(502).send({ error: 'the relay could not be asked, so nothing was saved: it may be down, or this instance has none', code: 'relay_unreachable' });
    // The problems are in the message itself: the page shows a failure's message and nothing else of it.
    if (check.configured !== true) return reply.status(422).send({ error: `this provider is not configured on the relay: ${Array.isArray(check.problems) ? check.problems.join('; ') : 'see the relay’s settings'}`, code: 'not_configured', check });
    if (check.reached !== true) return reply.status(422).send({ error: typeof check.note === 'string' ? check.note : 'the provider did not accept a call for this model', code: 'not_reached', check });
    await saveModel(store(), provider, model, new Date().toISOString());
    forgetChecks('ai');
    logger.info('a provider’s model was chosen', { event: 'ai_model_change', provider, model, account: req.userId });
    return reply.send({ check, ...(await view()) });
  });

  // Reads the providers' price pages now.
  app.post('/api/admin/ai/prices/fetch', { preHandler: [requireAuth, onlyAdmins], config: { rateLimit: { max: 6, timeWindow: '1 minute' } } }, async (_req, reply) => {
    await refreshPrices(store());
    return reply.send(await view());
  });

  // Applies one proposal: the price the page named for a model, as the model's own.
  app.post<{ Body: { model?: unknown } }>('/api/admin/ai/prices/apply', { preHandler: [requireAuth, onlyAdmins, requireRecentAuth] }, async (req, reply) => {
    const proposal = (await lastFetch(store()))?.proposals.find(p => p.model === req.body?.model);
    if (!proposal) return reply.status(404).send({ error: 'there is no proposal for that model: fetch the prices again' });
    const problem = await changeModelPrice(store(), proposal.model, { input: proposal.inputPerMillionEur, output: proposal.outputPerMillionEur }, new Date().toISOString());
    if (problem) return reply.status(400).send({ error: problem });
    logger.info('a model’s price was applied from the provider’s page', { event: 'ai_price_apply', model: proposal.model, account: req.userId });
    return reply.send(await view());
  });

  // Sets a model's own price by hand, or forgets it (null).
  app.put<{ Body: { model?: unknown; input?: unknown; output?: unknown } }>('/api/admin/ai/prices', { preHandler: [requireAuth, onlyAdmins, requireRecentAuth] }, async (req, reply) => {
    const { model, input, output } = req.body ?? {};
    const problem = await changeModelPrice(store(), model, input === null || input === undefined ? null : { input, output }, new Date().toISOString());
    if (problem) return reply.status(400).send({ error: problem });
    return reply.send(await view());
  });
}
