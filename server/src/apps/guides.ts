import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The guides for whoever builds a clinic's app (docs/integrations.md, docs/clinic-backbone.md), read from the docs the server ships with: served to
 * the developer page (`/developers`), and to the documentation's MCP server (`apps/mcp.ts`). One text, in the repository, read by all three.
 */
export const GUIDES = { integrations: 'integrations.md', 'clinic-backbone': 'clinic-backbone.md' } as const;
export type GuideName = keyof typeof GUIDES;
export const isGuide = (v: unknown): v is GuideName => typeof v === 'string' && Object.hasOwn(GUIDES, v);

const here = path.dirname(fileURLToPath(import.meta.url));
/** Where the guides are: `docs/` beside the server (`server/src/apps` and `server/dist/apps` alike are three levels in). */
const docsDir = () => path.resolve(here, '../../../docs');

export interface Guide { name: GuideName; title: string; markdown: string }
export interface Section { guide: GuideName; anchor: string; heading: string; text: string }

/** A heading's anchor, as GitHub makes it: lower case, punctuation dropped, spaces to hyphens. */
export const anchorOf = (heading: string) => heading.trim().toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, '').replace(/\s/g, '-');

const cache = new Map<GuideName, Guide>();
/** A guide, with its links to the other guide pointed at the developer page, and any other page of the docs at `/docs`. */
export function guide(name: GuideName): Guide {
  const known = cache.get(name);
  if (known) return known;
  const raw = fs.readFileSync(path.join(docsDir(), GUIDES[name]), 'utf8');
  const markdown = raw.replace(/\]\(([a-z0-9-]+)\.md(#[^)]*)?\)/g, (_m, file: string, anchor: string | undefined) => (isGuide(file) ? `](/developers/${file}${anchor ?? ''})` : '](/docs)'));
  const title = /^#\s+(.+)$/m.exec(markdown)?.[1] ?? name;
  const g = { name, title, markdown };
  cache.set(name, g);
  return g;
}

/** A guide cut at its headings (## and ###), each with its anchor. */
export function sections(name: GuideName): Section[] {
  const out: Section[] = [];
  let current: Section | null = null;
  let fenced = false;
  for (const line of guide(name).markdown.split('\n')) {
    if (line.startsWith('```')) fenced = !fenced;
    const h = !fenced ? /^#{2,3}\s+(.+)$/.exec(line) : null;
    if (h) {
      current = { guide: name, anchor: anchorOf(h[1]), heading: h[1], text: '' };
      out.push(current);
    } else if (current) current.text += `${line}\n`;
  }
  return out.map(s => ({ ...s, text: s.text.trim() }));
}

/** The sections of both guides that hold every word asked for, the most mentions first. */
export function search(query: string, limit = 8): Array<Section & { score: number }> {
  const words = query.toLowerCase().split(/\s+/).filter(w => w.length > 1).slice(0, 12);
  if (!words.length) return [];
  const found: Array<Section & { score: number }> = [];
  for (const name of Object.keys(GUIDES) as GuideName[]) {
    for (const s of sections(name)) {
      const hay = `${s.heading}\n${s.text}`.toLowerCase();
      if (!words.every(w => hay.includes(w))) continue;
      const score = words.reduce((n, w) => n + hay.split(w).length - 1 + (s.heading.toLowerCase().includes(w) ? 5 : 0), 0);
      found.push({ ...s, score });
    }
  }
  return found.sort((a, b) => b.score - a.score).slice(0, limit);
}
