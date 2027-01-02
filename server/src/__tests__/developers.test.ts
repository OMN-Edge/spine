import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildTestApp } from './helpers/app.js';
import { OPERATIONS } from '../apps/openapi.js';
import { GUIDES, sections, type GuideName } from '../apps/guides.js';

/**
 * What whoever builds a clinic's app reads (docs/integrations.md, "For developers"): the description of every route an app calls, held to the routes
 * the server registers; the guides as Markdown; and the documentation's MCP server, played as a coding assistant would.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => fs.readFileSync(path.resolve(here, rel), 'utf8');
/** The routes an app calls: every route of these files under these prefixes, as `METHOD /path/{param}`. */
const APP_FILES = ['../routes/apps.ts', '../routes/inboxes.ts', '../routes/backbone.ts', '../routes/clinic-people.ts', '../routes/clinic-patients.ts', '../routes/deposits.ts', '../routes/patient-copies.ts', '../routes/developers.ts'];
const APP_PREFIXES = ['/.well-known/', '/api/oauth/token', '/api/oauth/userinfo', '/api/oauth/jwks', '/api/inbox/', '/api/apps/events', '/api/backbone/', '/api/openapi.json', '/api/developer-guides/', '/api/mcp'];
/** The pages an app sends a person to: in the description, served by the web app. */
const PAGES = ['/connect-app', '/app-link'];

describe('for developers', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  beforeAll(async () => { app = await buildTestApp(); });
  afterAll(async () => { await app.close(); });
  const mcp = (message: unknown, headers: Record<string, string> = {}) => app.inject({ method: 'POST', url: '/api/mcp', headers: { 'content-type': 'application/json', origin: 'https://ide.example', 'sec-fetch-site': 'cross-site', ...headers }, payload: JSON.stringify(message) });

  it('describes every route an app calls, and nothing the server does not serve', () => {
    const served = new Set<string>();
    for (const file of APP_FILES) {
      for (const m of read(file).matchAll(/\.(get|post|put|delete)(?:<[^']*?>)?\('(\/[^']*)'/g)) {
        if (APP_PREFIXES.some(p => m[2].startsWith(p))) served.add(`${m[1].toUpperCase()} ${m[2].replace(/:([a-z]+)/g, '{$1}')}`);
      }
    }
    // The pieces of a large upload on a disk are registered through `registerPieceRoute` (uploads/pieces.ts), the path given by each caller.
    for (const file of APP_FILES) {
      for (const m of read(file).matchAll(/registerPieceRoute<[^>]*>\(app, \{\s*path: '(\/[^']*)'/g)) served.add(`PUT ${m[1].replace(/:([a-z]+)/g, '{$1}')}`);
    }
    // The MCP route's GET only says to POST.
    served.delete('GET /api/mcp');
    expect(served.size).toBeGreaterThan(20);
    const described = new Set(OPERATIONS.filter(o => !PAGES.includes(o.path)).map(o => `${o.method.toUpperCase()} ${o.path}`));
    expect([...described].sort()).toEqual([...served].sort());
    const routes = read('../../../web/src/App.tsx');
    for (const page of PAGES) expect(routes).toContain(`path="${page}"`);
  });

  it('points every route at a section of a guide that exists', () => {
    for (const o of OPERATIONS) {
      const [file, anchor] = o.guide.split('#');
      expect(Object.keys(GUIDES)).toContain(file);
      expect(sections(file as GuideName).map(s => s.anchor), o.guide).toContain(anchor);
    }
  });

  it('serves the description and the guides to any origin, with the guides’ links pointed at the developer page', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/openapi.json' });
    expect(res.headers['access-control-allow-origin']).toBe('*');
    const spec = res.json();
    expect(spec.openapi).toBe('3.1.0');
    expect(spec.paths['/api/backbone/clinics/{id}/files/{file}/records'].post.security).toEqual([{ backboneSession: [] }]);
    // The feed's events as the guide's step 8 gives them: every kind and every field an app may find in one.
    const feedDescription = JSON.stringify(spec.paths['/api/apps/events'].get);
    for (const word of ['taken', 'refused', 'study_taken', 'study_declined', 'study_expired', 'history_window', 'inbox_ended', 'skipped', 'reason', 'until', 'study']) expect(feedDescription).toContain(word);
    const g = (await app.inject({ method: 'GET', url: '/api/developer-guides/integrations' })).json();
    expect(g.title).toBe('Apps that work with Spine');
    expect(g.markdown).toContain('](/developers/clinic-backbone)');
    expect(g.markdown).not.toMatch(/\]\([a-z-]+\.md/);
    expect((await app.inject({ method: 'GET', url: '/api/developer-guides/..%2F..%2Fpackage' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/api/developer-guides/constructor' })).statusCode).toBe(404);
  });

  it('answers a coding assistant over MCP: routes, one route with its guide, the guides and a search', async () => {
    const init = (await mcp({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'an-ide', version: '1' } } }));
    expect(init.statusCode).toBe(200);
    expect(init.json().result).toMatchObject({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'spine-docs' } });
    expect((await mcp({ jsonrpc: '2.0', method: 'notifications/initialized' })).statusCode).toBe(202);
    const tools = (await mcp({ jsonrpc: '2.0', id: 2, method: 'tools/list' })).json().result.tools.map((t: { name: string }) => t.name);
    expect(tools).toEqual(['list_routes', 'get_route', 'read_guide', 'search_docs']);
    const callTool = async (name: string, args: Record<string, unknown>) => (await mcp({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name, arguments: args } })).json().result;
    expect((await callTool('list_routes', { tag: 'Clinic backbone' })).content[0].text).toContain('POST /api/backbone/people/sign-in/passkey');
    const route = (await callTool('get_route', { method: 'POST', path: '/api/inbox/{id}/deliveries' })).content[0].text;
    expect(route).toContain('crypto_box_seal');
    expect(route).toContain('"inboxToken"');
    expect((await callTool('get_route', { method: 'GET', path: '/api/accounts' })).isError).toBe(true);
    expect((await callTool('read_guide', { name: 'clinic-backbone', section: '8-when-every-way-in-is-lost' })).content[0].text).toContain('PUT /api/backbone/clinics/<id>/me/key');
    expect((await callTool('search_docs', { query: 'recovery key' })).content[0].text).toMatch(/^clinic-backbone#/);
    const resource = (await mcp({ jsonrpc: '2.0', id: 4, method: 'resources/read', params: { uri: 'spine://openapi.json' } })).json().result.contents[0];
    expect(JSON.parse(resource.text).openapi).toBe('3.1.0');
    expect((await mcp({ jsonrpc: '2.0', id: 5, method: 'nope' })).json().error.code).toBe(-32601);
    expect((await mcp([{ jsonrpc: '2.0', id: 6, method: 'ping' }])).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: '/api/mcp' })).statusCode).toBe(405);
  });
});
