import { GUIDES, guide, isGuide, search, sections, type GuideName } from './guides.js';
import { OPERATIONS } from './openapi.js';

/**
 * The documentation of the routes a clinic's app calls, as an MCP server (Model Context Protocol, Streamable HTTP with JSON answers, no session):
 * a developer's coding assistant lists the routes, reads one with its guide section, and reads or searches the guides. It serves documentation only:
 * it calls no route, reads no account, and is the same for everyone, so it needs no key. `routes/developers.ts` serves it at `/api/mcp`.
 */
const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
type Json = Record<string, unknown>;
export interface RpcMessage { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown }

const text = (t: string, isError = false) => ({ content: [{ type: 'text', text: t }], ...(isError ? { isError: true } : {}) });
const routeLine = (o: typeof OPERATIONS[number]) => `${o.method.toUpperCase()} ${o.path} — ${o.summary}`;

export const TOOLS = [
  { name: 'list_routes', description: 'Lists the routes a clinic’s app calls on Spine, with what each does. Narrow by tag (Sign in with Spine, Visits and links, Clinic backbone, For developers) or by words in the path or summary.',
    inputSchema: { type: 'object', properties: { tag: { type: 'string' }, text: { type: 'string' } } } },
  { name: 'get_route', description: 'One route in full: its parameters, body, answers and errors (OpenAPI), and the section of the guide that explains it.',
    inputSchema: { type: 'object', properties: { method: { type: 'string', enum: ['GET', 'POST', 'PUT', 'DELETE'] }, path: { type: 'string', description: 'As list_routes gives it, e.g. /api/backbone/clinics/{id}' } }, required: ['method', 'path'] } },
  { name: 'read_guide', description: 'Reads a guide: integrations (Sign in with Spine, visits, appointment links) or clinic-backbone (a clinic’s own sealed records). Whole, or one section by its anchor; without a section, the answer starts with the list of sections.',
    inputSchema: { type: 'object', properties: { name: { type: 'string', enum: Object.keys(GUIDES) }, section: { type: 'string', description: 'A section’s anchor, e.g. 4-sending-a-visit' } }, required: ['name'] } },
  { name: 'search_docs', description: 'Finds the sections of both guides that hold every word asked for.', inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } },
];

function call(name: unknown, args: Json, openApi: () => Json): Json {
  if (name === 'list_routes') {
    const tag = typeof args.tag === 'string' ? args.tag.toLowerCase() : null;
    const words = typeof args.text === 'string' ? args.text.toLowerCase() : null;
    const found = OPERATIONS.filter(o => (!tag || o.tag.toLowerCase() === tag) && (!words || `${o.path} ${o.summary}`.toLowerCase().includes(words)));
    return text(found.length ? found.map(routeLine).join('\n') : 'No route matches.');
  }
  if (name === 'get_route') {
    const method = String(args.method ?? '').toLowerCase();
    const op = OPERATIONS.find(o => o.method === method && o.path === args.path);
    if (!op) return text(`No such route. Routes:\n${OPERATIONS.map(routeLine).join('\n')}`, true);
    const [file, anchor] = op.guide.split('#') as [GuideName, string];
    const section = sections(file).find(s => s.anchor === anchor);
    const spec = ((openApi().paths as Json)[op.path] as Json)[op.method];
    return text(`${routeLine(op)}\n\nOpenAPI:\n${JSON.stringify(spec, null, 2)}\n\nFrom the guide (${file}, ${section?.heading ?? anchor}):\n\n${section?.text ?? ''}`);
  }
  if (name === 'read_guide') {
    if (!isGuide(args.name)) return text(`No such guide: ${Object.keys(GUIDES).join(' or ')}.`, true);
    const all = sections(args.name);
    if (typeof args.section === 'string' && args.section) {
      const s = all.find(x => x.anchor === args.section);
      return s ? text(`## ${s.heading}\n\n${s.text}`) : text(`No such section. Sections: ${all.map(x => x.anchor).join(', ')}`, true);
    }
    return text(`Sections: ${all.map(x => x.anchor).join(', ')}\n\n${guide(args.name).markdown}`);
  }
  if (name === 'search_docs') {
    const found = typeof args.query === 'string' ? search(args.query) : [];
    return text(found.length ? found.map(s => `${s.guide}#${s.anchor} — ${s.heading}\n${s.text.slice(0, 600)}${s.text.length > 600 ? '…' : ''}`).join('\n\n---\n\n') : 'Nothing found; try fewer words, or read_guide.');
  }
  return { error: { code: -32602, message: `Unknown tool: ${String(name)}` } };
}

const RESOURCES = [
  ...(Object.keys(GUIDES) as GuideName[]).map(n => ({ uri: `spine://guides/${n}`, name: n, mimeType: 'text/markdown', description: `The ${n} guide.` })),
  { uri: 'spine://openapi.json', name: 'openapi', mimeType: 'application/json', description: 'The routes a clinic’s app calls (OpenAPI 3.1).' },
];

/** The answer to one JSON-RPC message, or null for a notification (answered 202 with no body). */
export function answer(m: RpcMessage, openApi: () => Json, version: string): Json | null {
  const id = typeof m.id === 'string' || typeof m.id === 'number' ? m.id : null;
  if (m.jsonrpc !== '2.0' || typeof m.method !== 'string') return { jsonrpc: '2.0', id, error: { code: -32600, message: 'Not a JSON-RPC 2.0 request' } };
  if (id === null) return null;
  const params = (m.params && typeof m.params === 'object' ? m.params : {}) as Json;
  const ok = (result: Json) => ({ jsonrpc: '2.0', id, result });
  switch (m.method) {
    case 'initialize': {
      const asked = typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
      return ok({
        protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0],
        capabilities: { tools: {}, resources: {} },
        serverInfo: { name: 'spine-docs', title: 'Spine for clinic apps: documentation', version },
        instructions: 'The documentation of the routes a clinic’s app calls on Spine. Start with list_routes or search_docs; get_route gives a route in full with its guide section. Everything here is read-only documentation. For an app in JavaScript or TypeScript, spine-client (https://github.com/OMN-Edge/spine-client, MIT) implements the app’s side of both guides; the guides remain the contract.',
      });
    }
    case 'ping': return ok({});
    case 'tools/list': return ok({ tools: TOOLS });
    case 'tools/call': {
      const r = call(params.name, (params.arguments && typeof params.arguments === 'object' ? params.arguments : {}) as Json, openApi);
      return 'error' in r ? { jsonrpc: '2.0', id, error: r.error } : ok(r);
    }
    case 'resources/list': return ok({ resources: RESOURCES });
    case 'resources/read': {
      const uri = String(params.uri ?? '');
      const g = /^spine:\/\/guides\/(.+)$/.exec(uri)?.[1];
      if (isGuide(g)) return ok({ contents: [{ uri, mimeType: 'text/markdown', text: guide(g).markdown }] });
      if (uri === 'spine://openapi.json') return ok({ contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(openApi(), null, 2) }] });
      return { jsonrpc: '2.0', id, error: { code: -32002, message: 'Resource not found' } };
    }
    default: return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${m.method}` } };
  }
}
