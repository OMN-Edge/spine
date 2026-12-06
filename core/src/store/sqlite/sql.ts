import type { Statement } from './driver.js';

/** `?, ?, ?`: the placeholders of an `IN (…)` list or a row of `n` values. */
export const marks = (n: number): string => Array.from({ length: n }, () => '?').join(', ');

/** The number a statement selects as `n` (a `COUNT(*) AS n`, a `SUM`, a next number), whatever width the driver hands it back in. */
export const countOf = (statement: Statement, ...params: unknown[]): number => Number((statement.get(...params) as { n: number | bigint }).n);
