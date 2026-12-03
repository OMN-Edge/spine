import { getStore } from '../store/index.js';
import { unitKey } from '../units.js';
import { pairKey } from './index.js';

/**
 * Joins, with no model, the rows of Trends that are one test by every sign the screen shows: the same shown name and the same unit, and never both
 * on one paper (systolic and diastolic blood pressure are both printed "TA", in mmHg, side by side on every sheet). Measured on invented papers
 * (2026-11-26): reading four documents at a time, the same sixty pages gave 25 rows where one at a time gave 19, the extra ones being one test
 * named two ways by the model in documents read side by side ("thyrotropin" beside "thyroid stimulating hormone", both shown "Tirotropină (TSH)").
 *
 * The smaller row is joined into the larger through the ordinary merge, so each value remembers where it was and "Separate" takes it back; a pair
 * the owner separated, or said are different, is never joined again. Answers what was joined, for the upload's notice.
 */
export async function joinSameTests(userId: string): Promise<Array<{ name: string; values: number }>> {
  const store = getStore();
  const tests = await store.measurements.names(userId);
  const docs = await store.documents.listFor(userId, { limit: 100_000, offset: 0, includeUnconfirmed: true });
  const together = new Map<string, Set<string>>();
  for (const d of docs) {
    const here = new Set((await store.measurements.listForDocument(userId, d.id)).map(m => m.canonical));
    for (const c of here) together.set(c, new Set([...(together.get(c) ?? []), ...here]));
  }
  const different = await store.matchDecisions.list(userId, 'test');
  const groups = new Map<string, typeof tests>();
  for (const t of tests) {
    const key = `${t.name.trim().toLowerCase()}|${unitKey(t.unit) ?? ''}`;
    groups.set(key, [...(groups.get(key) ?? []), t]);
  }
  const joined: Array<{ name: string; values: number }> = [];
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const [target, ...rest] = [...group].sort((a, b) => b.count - a.count || a.canonical.localeCompare(b.canonical));
    for (const other of rest) {
      if (together.get(target!.canonical)?.has(other.canonical) || different.has(pairKey(target!.canonical, other.canonical))) continue;
      if ((await store.measurements.mergeTests(userId, other.canonical, target!.canonical)) !== 'ok') continue;
      together.set(target!.canonical, new Set([...(together.get(target!.canonical) ?? []), ...(together.get(other.canonical) ?? [])]));
      joined.push({ name: target!.name, values: other.count });
    }
  }
  return joined;
}
