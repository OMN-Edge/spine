/**
 * How the printed card's lines are fitted to its two faces (T-52, DESIGN-6 section 3, and the owner's rule of 2026-11-26: "either a long card or a
 * dual language card, one side per language, no mixing"). The page lays the card out at its real size, measures it, and asks this for the next step
 * while a face is too tall.
 *  - A card in one language: the front gives whole rows to the back, never part of a list (the owner, 2026-11-26: a helper who reads two of four
 *    conditions has no reason to look for the rest): the notes, the ID, then the longer of the medicines and the conditions, then the other. The
 *    allergies and whom to call stay; the front says the card continues on the back. When the back is full too its type goes to 6.5pt, then lines are
 *    left out.
 *  - A card in two languages: the front is the first language, the back the second, and nothing moves between them. Each face that is too tall
 *    takes the smaller type, then leaves its least urgent lines out, in the same order.
 * What is left out is counted on its face. Pure, so the order is tested apart from any drawing.
 */
export type Kind = 'allergies' | 'medicines' | 'conditions' | 'contact' | 'id' | 'notes';
export interface CardRow { kind: Kind; items: string[] }
export interface CardPlan {
  /** The first language's rows on the front, in their order. */
  front: CardRow[];
  /** A card in one language: what the front could not hold, on the back. */
  moved: CardRow[];
  /** A card in two languages: the second language, the whole back. */
  second: CardRow[];
  /** Lines left out of each face, counted on it. */
  omitted: { front: number; back: number };
  /** Each face's type one step down. */
  small: { front: boolean; back: boolean };
}

const ORDER: Kind[] = ['allergies', 'medicines', 'conditions', 'contact', 'id', 'notes'];
const sorted = (rows: CardRow[]) => [...rows].sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
const count = (rows: CardRow[], kind: Kind) => rows.find(r => r.kind === kind)?.items.length ?? 0;
const without = (rows: CardRow[], kind: Kind) => rows.map(r => (r.kind === kind ? { ...r, items: r.items.slice(0, -1) } : r)).filter(r => r.items.length > 0);

export const startPlan = (front: CardRow[], second: CardRow[]): CardPlan =>
  ({ front: front.filter(r => r.items.length > 0), moved: [], second: second.filter(r => r.items.length > 0), omitted: { front: 0, back: 0 }, small: { front: false, back: false } });

/** Whether the card is in two languages: then each face is one language. */
export const twoLanguages = (plan: CardPlan) => plan.second.length > 0;

/** The row whose last line goes next (to the back, or out), the least urgent first; null when only what must stay is left. */
function leastUrgent(rows: CardRow[]): Kind | null {
  for (const kind of ['notes', 'id'] as const) if (count(rows, kind) > 0) return kind;
  const [m, c] = [count(rows, 'medicines'), count(rows, 'conditions')];
  if (m > 1 || c > 1) return m >= c ? 'medicines' : 'conditions';
  return count(rows, 'allergies') > 1 ? 'allergies' : null;
}

/** On a face that is full: the smaller type first, then its least urgent line left out and counted. Null when nothing more can go. */
function shrink(plan: CardPlan, face: 'front' | 'back', rowsOf: 'front' | 'moved' | 'second'): CardPlan | null {
  if (!plan.small[face]) return { ...plan, small: { ...plan.small, [face]: true } };
  const rows = plan[rowsOf];
  // On the back of a card in one language every line is one the front could not hold: they go the least urgent first, the allergies last of all.
  const kind = leastUrgent(rows) ?? (rowsOf === 'front' ? null : (['medicines', 'conditions', 'allergies'] as const).find(k => count(rows, k) > 0) ?? null);
  if (!kind) return null;
  return { ...plan, [rowsOf]: without(rows, kind), omitted: { ...plan.omitted, [face]: plan.omitted[face] + 1 } };
}

/** The row a card in one language moves whole to the back next: the notes, the ID, the longer list of the medicines and the conditions, the other. */
function nextRow(rows: CardRow[]): Kind | null {
  const lists: Kind[] = count(rows, 'medicines') >= count(rows, 'conditions') ? ['medicines', 'conditions'] : ['conditions', 'medicines'];
  return (['notes', 'id', ...lists] as Kind[]).find(kind => count(rows, kind) > 0) ?? null;
}

/** The front is too tall. */
export function fitFront(plan: CardPlan): CardPlan | null {
  if (twoLanguages(plan)) return shrink(plan, 'front', 'front');
  // One language: a whole row moves to the back, in its place there.
  const kind = nextRow(plan.front);
  if (!kind) return shrink(plan, 'front', 'front');
  return { ...plan, front: plan.front.filter(r => r.kind !== kind), moved: sorted([...plan.moved, plan.front.find(r => r.kind === kind)!]) };
}

/** What the fitted card leaves out, row by row, of each language (the first is the front's, with what it moved to the back), for the page to say before it is printed. */
export interface LeftOut { side: 'first' | 'second'; kind: Kind; n: number }
export function leftOut(start: CardPlan, plan: CardPlan): LeftOut[] {
  const missing = (side: LeftOut['side'], from: CardRow[], kept: CardRow[][]) =>
    from.map(r => ({ side, kind: r.kind, n: r.items.length - kept.reduce((sum, rows) => sum + count(rows, r.kind), 0) })).filter(x => x.n > 0);
  return [...missing('first', start.front, [plan.front, plan.moved]), ...missing('second', start.second, [plan.second])];
}

/** The back is too tall. */
export function fitBack(plan: CardPlan): CardPlan | null {
  return twoLanguages(plan) ? shrink(plan, 'back', 'second') : shrink(plan, 'back', 'moved');
}
