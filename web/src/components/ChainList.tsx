import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useI18n } from '../i18n';
import { useFormat } from '../format';

interface ChainNodeLike { id: string; doc_date: string | null }
interface ChainEdgeLike { from: string; to: string; kind: 'requests' | 'follow_up' | 'same_episode' }

/**
 * The confirmed chain of a document, the owner's page and a link's alike: each document on the line, the one open marked, the others links (`hrefOf`), and under
 * each the links that lead to it said in words. The other document is named with its date ("Medical report · 3 Mar 2026"), since several share a title.
 * `after` adds to a link's line (the owner's Remove).
 */
export default function ChainList<N extends ChainNodeLike, E extends ChainEdgeLike>({ nodes, edges, hereId, hrefOf, nameOf, after }: {
  nodes: N[];
  edges: E[];
  hereId: string;
  hrefOf: (id: string) => string;
  /** A document's name as the page shows it (in its reader's language). */
  nameOf: (node: N) => string;
  after?: (edge: E) => ReactNode;
}) {
  const { t } = useI18n();
  const format = useFormat();
  const byId = new Map(nodes.map(n => [n.id, n]));
  const label = (n: N | undefined) => (n ? [nameOf(n), n.doc_date ? format.date(n.doc_date) : null].filter(Boolean).join(' · ') : '');
  const phrase = (e: E): string => {
    const document = label(byId.get(e.from));
    switch (e.kind) {
      case 'requests': return t('requested by {document}', { document });
      case 'follow_up': return t('follow-up of {document}', { document });
      case 'same_episode': return t('same episode as {document}', { document });
    }
  };
  return (
    <ol className="border-l-2 border-gray-200 ml-1 space-y-3">
      {nodes.map(n => {
        const here = n.id === hereId;
        return (
          <li key={n.id} className="pl-4 relative">
            <span className={`absolute -left-[7px] top-1.5 w-3 h-3 rounded-full border-2 border-white ${here ? 'bg-brand-600' : 'bg-gray-400'}`} />
            <div className="flex items-baseline justify-between gap-3">
              {here
                ? <span className="text-sm font-medium text-gray-900 truncate">{nameOf(n)}</span>
                : <Link to={hrefOf(n.id)} className="text-sm text-brand-700 hover:underline truncate">{nameOf(n)}</Link>}
              <span className="text-xs text-gray-500 shrink-0">{n.doc_date ? format.date(n.doc_date) : ''}</span>
            </div>
            {edges.filter(e => e.to === n.id).map(e => (
              <div key={`${e.from}|${e.kind}`} className="mt-1 text-xs text-gray-600">
                <span>{phrase(e)}</span>
                {after?.(e)}
              </div>
            ))}
          </li>
        );
      })}
    </ol>
  );
}
