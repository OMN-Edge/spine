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
  // Which tests are printed on one paper together, asked once of the store (it read every document's values on every upload).
  const together = new Map<string, Set<string>>();
  for (const [a, b] of await store.measurements.testsTogether(userId)) {
    together.set(a, (together.get(a) ?? new Set()).add(b));
    together.set(b, (together.get(b) ?? new Set()).add(a));
  }
  const different = await store.matchDecisions.list(userId, 'test');
  const groups = new Map<string, typeof tests>();
  for (const t of tests) {
    const key = `${t.name.trim().toLowerCase()}|${unitKey(t.unit) ?? ''}`;
    groups.set(key, [...(groups.get(key) ?? []), t]);
  }
  // Every join of this upload's, or none: a merge that fails half-way leaves no test half joined.
  return store.transaction(async tx => {
    const joined: Array<{ name: string; values: number }> = [];
    for (const group of groups.values()) {
      if (group.length < 2) continue;
      const [target, ...rest] = [...group].sort((a, b) => b.count - a.count || a.canonical.localeCompare(b.canonical));
      for (const other of rest) {
        if (together.get(target!.canonical)?.has(other.canonical) || different.has(pairKey(target!.canonical, other.canonical))) continue;
        if ((await tx.measurements.mergeTests(userId, other.canonical, target!.canonical)) !== 'ok') continue;
        // One the owner hid stays hidden: joining it by itself does not bring it back to Trends.
        if (other.hidden) await tx.measurements.setHidden(userId, target!.canonical, true);
        together.set(target!.canonical, new Set([...(together.get(target!.canonical) ?? []), ...(together.get(other.canonical) ?? [])]));
        joined.push({ name: target!.name, values: other.count });
      }
    }
    return joined;
  });
}
