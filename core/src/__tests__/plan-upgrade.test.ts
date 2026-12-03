import { describe, expect, it } from 'vitest';
import { isUpgrade, planFor } from '../billing/plans.js';

/** Which plan a screen offers for what a person asked for, and which changes of a subscription are an upgrade paid for now. */
describe('the plan that gives what was asked for', () => {
  it('is the least plan above the current one that gives it', () => {
    expect(planFor('people', 'premium')).toBe('family');
    expect(planFor('people', 'free')).toBe('family');
    expect(planFor('translation', 'essential')).toBe('premium');
    expect(planFor('translation', 'free')).toBe('premium');
    expect(planFor('chat', 'free')).toBe('essential');
    expect(planFor('shares', 'free')).toBe('essential');
    expect(planFor('pages', 'free')).toBe('essential');
    expect(planFor('files_export', 'essential')).toBe('premium');
    expect(planFor('delegation', 'premium')).toBe('family');
    expect(planFor('reading', 'premium')).toBe('family');
    expect(planFor('reading', 'free')).toBe('essential');
  });

  it('is the least paid plan for a trial’s reading: the trial’s pages are a total that does not start again, and every plan gives pages each month', () => {
    expect(planFor('reading', 'trial')).toBe('essential');
  });

  it('is none above the top plan', () => {
    expect(planFor('people', 'family')).toBe(null);
    expect(planFor('reading', 'family')).toBe(null);
  });
});

describe('an upgrade', () => {
  it('is a higher plan on the same interval, or yearly from monthly', () => {
    expect(isUpgrade('premium', 'month', 'family', 'month')).toBe(true);
    expect(isUpgrade('premium', 'year', 'family', 'year')).toBe(true);
    expect(isUpgrade('premium', 'month', 'premium', 'year')).toBe(true);
    expect(isUpgrade('essential', 'month', 'family', 'year')).toBe(true);
  });

  it('is not moving down, staying put, or yearly to monthly', () => {
    expect(isUpgrade('family', 'month', 'premium', 'month')).toBe(false);
    expect(isUpgrade('premium', 'year', 'premium', 'year')).toBe(false);
    expect(isUpgrade('premium', 'year', 'family', 'month')).toBe(false);
    expect(isUpgrade('premium', 'year', 'premium', 'month')).toBe(false);
  });
});
