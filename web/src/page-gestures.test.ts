import { describe, expect, it } from 'vitest';
import { MAX_SCALE, pinchScale, swipeStep } from './page-gestures';

/** A page shown large moves like a photo on a phone: a quick sideways swipe changes the page, a slow drag or a scroll does not, and two fingers zoom. */
describe('a finger on a page shown large', () => {
  it('moves to the next page when it swipes left, and to the previous when it swipes right', () => {
    expect(swipeStep(-120, 10, 200)).toBe(1);
    expect(swipeStep(120, -10, 200)).toBe(-1);
  });

  it('does not move on a short drag, a slow one, or one that is mostly up or down', () => {
    expect(swipeStep(-40, 0, 200)).toBe(0);
    expect(swipeStep(-120, 0, 900)).toBe(0);
    expect(swipeStep(-80, 70, 200)).toBe(0);
  });

  it('zooms with two fingers, from the page’s own size to at most four times', () => {
    expect(pinchScale(100, 200, 1)).toBe(2);
    expect(pinchScale(100, 50, 1)).toBe(1);
    expect(pinchScale(100, 1000, 2)).toBe(MAX_SCALE);
    expect(pinchScale(0, 100, 1.5)).toBe(1.5);
  });
});
