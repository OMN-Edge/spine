import type { HttpApp } from '../http.js';
import { getStore } from '../store/index.js';
import { requireAuth } from './middleware.js';

/**
 * What became of each zip the person uploaded (`archive/import.ts`, `import_reports`): the Upload page shows a report until the person ticks it as
 * seen, a success as much as one with files left out, and lists what was left out or needs a look. Owner only; nothing here reaches a model.
 */
export async function importRoutes(app: HttpApp) {
  app.addHook('preHandler', requireAuth);

  app.get('/api/imports', async (req, reply) => {
    return reply.header('Cache-Control', 'no-store').send({ reports: await getStore().importReports.unseen(req.userId) });
  });

  app.post<{ Params: { id: string } }>('/api/imports/:id/seen', async (req, reply) => {
    if (!(await getStore().importReports.seen(req.userId, req.params.id, new Date().toISOString()))) return reply.status(404).send({ error: 'no such report' });
    return reply.send({ ok: true });
  });
}
