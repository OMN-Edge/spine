import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, type ChatSource } from '../api';
import { useI18n } from '../i18n';
import { useFormat } from '../format';
import { documentTitle } from '../titles';

/** What a cited section is called on the page. */
export const SECTION_NAMES: Record<string, string> = {
  summary: 'Summary', notes: 'Notes', doctors: 'Doctors', results: 'Measurements', fields: 'Extracted fields', chain: 'Connected documents',
};

/** The source a citation in the text stands for: the exact label, or the document if only a section was shown. */
export function sourceFor(label: string, sources: ChatSource[]): ChatSource | undefined {
  return sources.find(s => s.label === label) ?? sources.find(s => s.label.split('.')[0] === label.split('.')[0]);
}

/**
 * The papers an answer cites, in the order it first cites them, one number a paper: its summary and its results are one source, named by
 * the part cited where only one part of it is. Where the answer cites nothing, every source it was given. Each gets the number the text shows
 * (`numberOf`).
 */
export function numbered(text: string, sources: ChatSource[]): ChatSource[] {
  const cited: ChatSource[] = [];
  for (const [, label] of text.matchAll(/\[([DTCS]\d+(?:\.[a-z0-9_]+)?)\]/g)) {
    const source = sourceFor(label, sources);
    if (source && !cited.includes(source)) cited.push(source);
  }
  const pool = cited.length > 0 ? cited : sources;
  const papers: ChatSource[] = [];
  for (const source of pool) {
    const at = papers.findIndex(p => p.id === source.id);
    if (at < 0) papers.push(source);
    else if (papers[at].section !== source.section) papers[at] = { ...papers[at], section: undefined };
  }
  return papers;
}

/**
 * The papers the assistant was given with the question and the answer does not cite, one row a paper: every paper behind an answer is
 * listed under it, so a line with no number can be checked too.
 */
export function alsoRead(text: string, sources: ChatSource[]): ChatSource[] {
  const listed = new Set(numbered(text, sources).map(s => s.id));
  const out: ChatSource[] = [];
  for (const source of sources) {
    if (!source.read || listed.has(source.id) || out.some(o => o.id === source.id)) continue;
    out.push(source);
  }
  return out;
}

/** The number a citation shows: its paper's place in `numbered`. */
export const numberOf = (papers: ChatSource[], source: ChatSource) => papers.findIndex(p => p.id === source.id) + 1;

/**
 * Citations side by side that point at the same paper ("[D1] [D1.results]", "[D1], [D1]") are one number, not the same number twice: the first is
 * kept. Two that point at different papers stay.
 */
export function oneCitationEach(text: string, sources: ChatSource[]): string {
  // Side by side with a space or a comma between ("[D1], [D1]"): the model writes both.
  return text.replace(/\[[DTCS]\d+(?:\.[a-z0-9_]+)?\](?:\s*,?\s*\[[DTCS]\d+(?:\.[a-z0-9_]+)?\])+/g, run => {
    const seen = new Set<string>();
    return [...run.matchAll(/\[([DTCS]\d+(?:\.[a-z0-9_]+)?)\]/g)].filter(([, label]) => {
      const key = sourceFor(label!, sources)?.id ?? label!;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }).map(([whole]) => whole).join(' ');
  });
}

export const chipClass = 'inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded px-1 text-[10px] font-semibold bg-brand-50 text-brand-700';

/** The name of a source: the document (in the reader's language where there is one) and the part of it, if a part was cited. */
export function useSourceName(titleOf?: (source: ChatSource) => string | null | undefined) {
  const { t } = useI18n();
  return (source: ChatSource) => {
    const title = titleOf?.(source);
    const name = title ? documentTitle({ ...source, title }, t) : documentTitle(source, t);
    return `${name}${source.section ? ` · ${t(SECTION_NAMES[source.section] ?? source.section)}` : ''}`;
  };
}

/**
 * The owner's cited documents named in the interface language: what is already translated comes at once, the rest is translated in
 * the background and asked for again shortly. Null for a document already in that language, and until the title is ready.
 */
export function useOwnerTitles(ids: string[]): (source: ChatSource) => string | null {
  const { lang } = useI18n();
  const [titles, setTitles] = useState<Record<string, string | null>>({});
  const key = [...new Set(ids)].join(',');
  useEffect(() => {
    if (!key) return;
    let live = true;
    let timer: number | undefined;
    let tries = 0;
    const load = () => api.documents.titles(key.split(','), lang)
      .then(r => { if (!live) return; setTitles(r.titles); if (r.pending && tries++ < 8) timer = window.setTimeout(load, 3000); })
      .catch(() => {});
    load();
    return () => { live = false; window.clearTimeout(timer); };
  }, [key, lang]);
  return source => titles[source.id] ?? null;
}

/**
 * The list the numbers in an answer refer to, set apart from the answer so it reads as its own part: a heading, and one row for each
 * source with its number, the document and the part of it. Used by the owner's chat and a share recipient's, so they look the same.
 */
export default function AnswerSources({ sources, also = [], hrefOf, onFollow, titleOf, owner }: {
  sources: ChatSource[];
  /** The papers given and not cited (`alsoRead`), listed after the numbered ones without a number. */
  also?: ChatSource[];
  hrefOf: (source: ChatSource) => string;
  onFollow?: () => void;
  /** A share recipient's names come from the page's own list. */
  titleOf?: (source: ChatSource) => string | null | undefined;
  /** The owner's: fetch the titles in the interface language. */
  owner?: boolean;
}) {
  const { t } = useI18n();
  const format = useFormat();
  const fetched = useOwnerTitles(owner ? [...sources, ...also].map(s => s.id) : []);
  const nameOf = useSourceName(owner ? fetched : titleOf);
  if (sources.length === 0 && also.length === 0) return null;
  const row = (source: ChatSource) => <>{nameOf(source)}{source.doc_date ? <span className="text-gray-500"> · {format.date(source.doc_date)}</span> : null}</>;
  const list = (
    <>
    <ol className="space-y-1.5">
        {sources.map((source, n) => (
          <li key={source.label}>
            <Link to={hrefOf(source)} onClick={onFollow} className="flex items-start gap-2 text-xs text-gray-800 hover:text-brand-700">
              <span className={`mt-px ${chipClass}`}>{n + 1}</span>
              <span className="min-w-0 break-words">{row(source)}</span>
            </Link>
          </li>
        ))}
    </ol>
    {also.length > 0 && (
      <>
        <p className={`${sources.length > 0 ? 'mt-2.5 ' : ''}mb-1 text-[10px] font-semibold uppercase tracking-wide text-gray-500`}>{t('Also read')}</p>
        <ul className="space-y-1">
          {also.map(source => (
            <li key={source.id}>
              <Link to={hrefOf(source)} onClick={onFollow} className="block break-words text-xs text-gray-700 hover:text-brand-700">{row(source)}</Link>
            </li>
          ))}
        </ul>
      </>
    )}
    </>
  );
  // A long list is folded, so the answer is not followed by a screen of sources: the numbers in the text still open each one.
  if (sources.length + also.length > 3) {
    return (
      <details className="mt-3 rounded-lg border border-brand-100 bg-brand-50/60 px-3 py-2">
        <summary className="cursor-pointer text-[10px] font-semibold uppercase tracking-wide text-brand-700">{t('Sources ({n})', { n: sources.length + also.length })}</summary>
        <div className="mt-1.5">{list}</div>
      </details>
    );
  }
  return (
    <div className="mt-3 rounded-lg border border-brand-100 bg-brand-50/60 px-3 py-2">
      <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-brand-700">{t('Sources')}</p>
      {list}
    </div>
  );
}
