import { describe, expect, it } from 'vitest';
import { withFilter } from './DocumentFilters';

describe('a filter set back to everything', () => {
  it('is taken out of the request, not sent as the word "undefined", which filtered the timeline and the search by it', () => {
    const chosen = withFilter({ provider: 'Clinica Exemplu', reviewed: 'false' }, 'provider', '');
    expect(chosen).toEqual({ reviewed: 'false' });
    expect(new URLSearchParams(chosen).toString()).toBe('reviewed=false');
    expect(new URLSearchParams(withFilter(chosen, 'reviewed', '')).toString()).toBe('');
    expect(withFilter({}, 'tag', 'thyroid')).toEqual({ tag: 'thyroid' });
  });
});
