import type { RegroupPlanView, UploadDocument, UploadLayout } from './api';

/**
 * The grouping an upload would have if the owner applied the suggestion of "Sort automatically", drawn before anything is saved: the documents it
 * makes, the documents that lose pages to them, and the ones it leaves as they are, in the order of the upload. Pure, so the screen and its test share it.
 */
type Page = UploadLayout['pages'][number];

/** One suggested document as the owner edits it: whether it is included, and its pages (one taken out stays where it is). */
export interface Suggestion {
  key: string;
  on: boolean;
  pages: string[];
  status: RegroupPlanView['groups'][number]['status'];
  confidence: number;
  title: string | null;
  reason: string;
}

export type PreviewItem =
  | { kind: 'new'; suggestion: Suggestion; pages: Page[]; from: UploadDocument[] }
  | { kind: 'changed'; doc: UploadDocument; pages: Page[]; lost: Page[] }
  | { kind: 'unchanged'; doc: UploadDocument; pages: Page[] };

export interface Preview {
  items: PreviewItem[];
  /** Suggestions the owner left out (or emptied), shown apart: their pages stay where they are. */
  left: Suggestion[];
  before: number;
  after: number;
  /** The groups of page ids to send, in reading order. */
  groups: string[][];
}

/** The suggestions of a plan, as they start: what the model confirmed is in, what it was unsure of or did not check is out. */
export function suggestionsOf(plan: RegroupPlanView): Suggestion[] {
  return plan.groups.map(g => ({ key: g.page_ids.join(), on: g.status === 'validated', pages: [...g.page_ids], status: g.status, confidence: g.confidence, title: g.title, reason: g.reason }));
}

export function previewOf(layout: Pick<UploadLayout, 'pages' | 'documents'>, suggestions: Suggestion[]): Preview {
  const byId = new Map(layout.pages.map(p => [p.id, p]));
  const included = suggestions.filter(s => s.on && s.pages.length > 0);
  const taken = new Set(included.flatMap(s => s.pages));
  const docOf = new Map<string, UploadDocument>();
  const pagesOf = (doc: UploadDocument) => layout.pages.filter(p => p.page_number >= doc.page_start && p.page_number <= doc.page_end);
  for (const doc of layout.documents) for (const p of pagesOf(doc)) docOf.set(p.id, doc);

  const items: Array<PreviewItem & { at: number }> = [];
  for (const doc of layout.documents) {
    const all = pagesOf(doc);
    const kept = all.filter(p => !taken.has(p.id));
    if (kept.length === 0) continue; // every page went to a new document: it is gone
    const lost = all.filter(p => taken.has(p.id));
    items.push(lost.length > 0 ? { kind: 'changed', doc, pages: kept, lost, at: kept[0]!.page_number } : { kind: 'unchanged', doc, pages: all, at: all[0]!.page_number });
  }
  for (const s of included) {
    const pages = s.pages.map(id => byId.get(id)).filter((p): p is Page => !!p);
    const from = [...new Set(pages.map(p => docOf.get(p.id)).filter((d): d is UploadDocument => !!d))];
    items.push({ kind: 'new', suggestion: s, pages, from, at: Math.min(...pages.map(p => p.page_number)) });
  }
  // In the order of the upload, by each document's first page there; a new document goes before one that starts on the same page.
  items.sort((a, b) => a.at - b.at || (a.kind === 'new' ? -1 : 1));
  return {
    items: items.map(({ at: _at, ...item }) => item as PreviewItem),
    left: suggestions.filter(s => !s.on || s.pages.length === 0),
    before: layout.documents.length,
    after: items.length,
    groups: included.map(s => s.pages),
  };
}
