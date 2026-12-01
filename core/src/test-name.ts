/**
 * What a test is called wherever it is listed or charted: the name most of its values carry, not its newest one (one paper's way of printing it); a tie goes to the
 * newest. One rule for the owner's list, a test's page and a share's, so the name a reader sees is the one its translation was kept for (T-182). `names` is oldest first.
 */
export function testName(names: string[]): string {
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  let best = names[names.length - 1] ?? '';
  let most = counts.get(best) ?? 0;
  for (const [name, n] of counts) if (n > most) { best = name; most = n; }
  return best;
}
