import type { FastifyInstance, FastifyReply } from 'fastify';
import { publicUrl } from 'spine-core/config.js';
import { openApi } from '../apps/openapi.js';
import { guide, isGuide } from '../apps/guides.js';
import { answer, type RpcMessage } from '../apps/mcp.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * What whoever builds a clinic's app reads (docs/integrations.md, "For developers"): the routes it calls described for machines, the guides as
 * Markdown for the developer page, and the same as an MCP server for a coding assistant. All public and read-only: they describe the routes, call
 * none, and hold nothing of anyone's.
 */
const open = (reply: FastifyReply) => reply.header('Access-Control-Allow-Origin', '*').header('Access-Control-Allow-Headers', 'Content-Type, Accept, Mcp-Protocol-Version, Mcp-Session-Id').header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');

/** The server's version, from its package (beside `src/` and `dist/` alike). */
const VERSION = (() => {
  try { return String(JSON.parse(fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../package.json'), 'utf8')).version ?? '0'); } catch { return '0'; }
})();

export async function developerRoutes(app: FastifyInstance) {
  const server = () => publicUrl('').replace(/\/$/, '');
  const description = () => openApi(server(), VERSION);

  app.get('/api/openapi.json', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (_req, reply) => open(reply).header('Cache-Control', 'public, max-age=300').send(description()));

  app.get<{ Params: { name: string } }>('/api/developer-guides/:name', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req, reply) => {
    if (!isGuide(req.params.name)) return reply.status(404).send({ error: 'integrations or clinic-backbone' });
    return open(reply).header('Cache-Control', 'public, max-age=300').send(guide(req.params.name));
  });

  app.options('/api/mcp', async (_req, reply) => open(reply).status(204).send());
  // No stream and no session: every answer is one JSON body (the transport allows it), so there is nothing to GET or to end.
  app.get('/api/mcp', async (_req, reply) => open(reply).status(405).header('Allow', 'POST').send({ error: 'POST a JSON-RPC message' }));
  app.post<{ Body: unknown }>('/api/mcp', { bodyLimit: 64_000, config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req, reply) => {
    open(reply).header('Cache-Control', 'no-store');
    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) return reply.status(400).send({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'One JSON-RPC message' } });
    const out = answer(body as RpcMessage, description, VERSION);
    return out ? reply.type('application/json').send(out) : reply.status(202).send();
  });
}
