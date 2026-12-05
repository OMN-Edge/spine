import { useRef, useState } from 'react';

/**
 * A key for each row of a list that can be removed, made when the row is made and kept with it: removing the second row takes its key away with it, so what the
 * third row holds of its own (a choice half typed in a box) stays with the third and does not move up into the second, as it did with the row's place for a key.
 * `count` is how many rows there are; rows that come from elsewhere (the list loaded) are given keys of their own.
 */
export function useRowKeys(count: number): { keys: number[]; added: () => void; removed: (index: number) => void } {
  const next = useRef(0);
  const [keys, setKeys] = useState<number[]>(() => Array.from({ length: count }, () => next.current++));
  let shown = keys;
  if (keys.length !== count) {
    shown = Array.from({ length: count }, (_, i) => keys[i] ?? next.current++);
    setKeys(shown);
  }
  return {
    keys: shown,
    added: () => setKeys(k => [...k, next.current++]),
    removed: index => setKeys(k => k.filter((_, i) => i !== index)),
  };
}
