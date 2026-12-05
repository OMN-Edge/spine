import type { HttpApp } from '../http.js';
import { DEMO_LANGUAGES } from '../demo/archive.js';
import { oneOf } from '../one-of.js';
import { demoState, loadDemo, removeDemo } from '../demo/index.js';
import { requireAuth } from './middleware.js';

const isDemoLanguage = oneOf(DEMO_LANGUAGES);

export async function demoRoutes(app: HttpApp) {
  app.addHook('preHandler', requireAuth);

  app.get('/api/demo', async (req, reply) => reply.header('Cache-Control', 'no-store').send(await demoState(req.userId)));

  // Sample records for trying Spine before uploading anything real: invented, in English or Romanian, written without a model.
  app.post<{ Body: { language?: unknown } }>('/api/demo', async (req, reply) => {
    const language = req.body?.language ?? 'en';
    if (!isDemoLanguage(language)) return reply.status(400).send({ error: `language must be one of ${DEMO_LANGUAGES.join(', ')}` });
    if ((await loadDemo(req.userId, language)) === 'already') return reply.status(409).send({ error: 'the sample records are already there' });
    return reply.status(202).send(await demoState(req.userId));
  });

  app.delete('/api/demo', async (req, reply) => {
    const outcome = await removeDemo(req.userId);
    if (outcome === 'busy') return reply.status(409).send({ error: 'the sample records are still being set up' });
    if (outcome === 'none') return reply.status(404).send({ error: 'there are no sample records' });
    return reply.send({ removed: true });
  });
}
