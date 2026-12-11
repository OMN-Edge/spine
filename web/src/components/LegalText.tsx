import { Fragment, type ReactNode } from 'react';
import { Link } from 'react-router-dom';

/**
 * The small Markdown of the legal texts and the developer guides: headings (with the anchors GitHub gives them), paragraphs, bullet and numbered
 * lists, tables, code blocks, `code`, **bold** and links. Rendered as elements, never as HTML. A link to a page of the app (`/terms`) is a router link,
 * one to a place on this page (`#…`) stays on it, and any other opens in a new tab with no referrer.
 */
const INLINE = /(\*\*[^*\n]+\*\*|`[^`\n]+`|\[[^\]\n]+\]\([^)\s]+\))/g;

/** A heading's anchor, as GitHub makes it (and the server's `apps/guides.ts`, whose routes link to them). */
export const anchorOf = (heading: string) => heading.trim().toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, '').replace(/\s/g, '-');

function inline(text: string): ReactNode[] {
  return text.split(INLINE).map((part, i) => {
    if (!part) return null;
    const bold = /^\*\*([^*\n]+)\*\*$/.exec(part);
    if (bold) return <strong key={i} className="font-semibold">{inline(bold[1])}</strong>;
    const code = /^`([^`\n]+)`$/.exec(part);
    if (code) return <code key={i} className="rounded bg-gray-100 px-1 py-0.5 font-mono text-[0.85em] text-gray-900 break-words">{code[1]}</code>;
    const link = /^\[([^\]\n]+)\]\(([^)\s]+)\)$/.exec(part);
    if (link) {
      // Only a page of the app, a place on this page, https or mail: anything else (a `javascript:` address, `//another.host`) is shown as text.
      if (!/^(\/(?!\/)|#|https:\/\/|mailto:)/.test(link[2])) return <Fragment key={i}>{inline(link[1])}</Fragment>;
      // The server's own pointers to the repository (server/src/routes/pointers.ts) are a page load, not a page of the app: the app has none by those names.
      if (/^\/(docs|source|security|integrations)$/.test(link[2])) return <a key={i} href={link[2]} rel="external" className="text-brand-600 hover:underline">{inline(link[1])}</a>;
      if (link[2].startsWith('/')) return <Link key={i} to={link[2]} className="text-brand-600 hover:underline">{inline(link[1])}</Link>;
      if (link[2].startsWith('#')) return <a key={i} href={link[2]} className="text-brand-600 hover:underline">{inline(link[1])}</a>;
      return <a key={i} href={link[2]} target="_blank" rel="noopener noreferrer" className="text-brand-600 hover:underline">{inline(link[1])}</a>;
    }
    return <Fragment key={i}>{part}</Fragment>;
  });
}

/** The text cut into blocks at blank lines, a code block (```) kept whole with its blank lines. */
function blocksOf(markdown: string): Array<{ code: string } | { lines: string[] }> {
  const out: Array<{ code: string } | { lines: string[] }> = [];
  let lines: string[] = [];
  let code: string[] | null = null;
  const flush = () => { if (lines.length) out.push({ lines }); lines = []; };
  for (const line of markdown.trim().split('\n')) {
    if (code) {
      if (line.startsWith('```')) { out.push({ code: code.join('\n') }); code = null; } else code.push(line);
    } else if (line.startsWith('```')) { flush(); code = []; }
    else if (!line.trim()) flush();
    else lines.push(line);
  }
  if (code) out.push({ code: code.join('\n') });
  flush();
  return out;
}

export default function LegalText({ markdown }: { markdown: string }) {
  return (
    <div className="space-y-3 text-sm text-gray-700 leading-relaxed">
      {blocksOf(markdown).map((block, i) => {
        if ('code' in block) return <pre key={i} className="overflow-x-auto rounded-md bg-gray-100 p-3 font-mono text-xs leading-relaxed text-gray-900"><code>{block.code}</code></pre>;
        const { lines } = block;
        const heading = /^(#{1,3})\s+(.*)$/.exec(lines[0]);
        if (heading && lines.length === 1) {
          const level = heading[1].length;
          const id = anchorOf(heading[2]);
          if (level === 1) return <h1 key={i} className="font-display text-3xl font-normal leading-tight text-gray-900">{inline(heading[2])}</h1>;
          if (level === 2) return <h2 key={i} id={id} className="scroll-mt-6 pt-3 font-display text-xl font-normal text-gray-900">{inline(heading[2])}</h2>;
          return <h3 key={i} id={id} className="scroll-mt-6 pt-2 font-medium text-gray-900">{inline(heading[2])}</h3>;
        }
        if (lines.every(l => l.startsWith('- '))) {
          return <ul key={i} className="list-disc pl-5 space-y-1">{lines.map((l, n) => <li key={n}>{inline(l.slice(2))}</li>)}</ul>;
        }
        if (lines.every(l => /^\d+\.\s/.test(l))) {
          return <ol key={i} className="list-decimal pl-5 space-y-1">{lines.map((l, n) => <li key={n}>{inline(l.replace(/^\d+\.\s+/, ''))}</li>)}</ol>;
        }
        if (lines.length >= 2 && lines.every(l => l.startsWith('|'))) {
          const rows = lines.map(l => l.replace(/^\||\|$/g, '').split('|').map(c => c.trim()));
          const [head, , ...body] = rows;
          return (
            <div key={i} className="overflow-x-auto">
              <table className="w-full text-xs border-collapse">
                <thead><tr>{head.map((c, n) => <th key={n} className="text-left font-medium text-gray-900 border-b border-gray-200 py-1.5 pr-3 align-top">{inline(c)}</th>)}</tr></thead>
                <tbody>{body.map((r, n) => <tr key={n}>{r.map((c, m) => <td key={m} className="border-b border-gray-100 py-1.5 pr-3 align-top">{inline(c)}</td>)}</tr>)}</tbody>
              </table>
            </div>
          );
        }
        return <p key={i}>{inline(lines.join(' '))}</p>;
      })}
    </div>
  );
}
