import { describe, expect, it } from 'vitest';
import { edgeSpeed, placeOn } from './drag-scroll';

describe('scrolling while a page is dragged', () => {
  it('goes up near the top and down near the bottom, faster the nearer the edge, and not in between', () => {
    expect(edgeSpeed(400, 800)).toBe(0);
    expect(edgeSpeed(200, 800)).toBe(0);
    expect(edgeSpeed(100, 800)).toBeLessThan(0);
    expect(edgeSpeed(10, 800)).toBeLessThan(edgeSpeed(100, 800));
    expect(edgeSpeed(-50, 800)).toBe(edgeSpeed(0, 800));
    expect(edgeSpeed(790, 800)).toBeCloseTo(-edgeSpeed(10, 800));
  });
});

describe('where a page dropped on another goes', () => {
  // The owner's finding: a page dragged in front of another could not be dragged back, since a drop always meant "before".
  it('takes that page’s place within its document, forwards as well as back', () => {
    expect(placeOn(['a', 'b'], 0, 'b', true)).toBe('a');
    expect(placeOn(['b', 'a'], 1, 'b', false)).toBeNull();
    expect(placeOn(['a', 'b', 'c'], 1, 'a', false)).toBe('c');
    expect(placeOn(['a', 'b'], 1, 'b', true)).toBe('b'); // on itself: where it is
  });
  it('goes before or after it by the side it is dropped on, from another document', () => {
    expect(placeOn(['a', 'b'], 0, 'x', false)).toBe('a');
    expect(placeOn(['a', 'b'], 0, 'x', true)).toBe('b');
    expect(placeOn(['a', 'b'], 1, 'x', true)).toBeNull();
  });
});
