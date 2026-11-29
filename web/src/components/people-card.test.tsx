import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { PeopleView } from './PeopleCard';

const draw = (kept: number | null, limit: number | null) => renderToStaticMarkup(<MemoryRouter><PeopleView kept={kept} limit={limit} /></MemoryRouter>);

describe('the account page’s people', () => {
  it('tells a plan for one person that keeps more people what that means, and the two ways on', () => {
    const page = draw(3, 1);
    expect(page).toContain('Your plan is for one person, and you keep the records of 3 people.');
    expect(page).toContain('change to Family');
    expect(page).toContain('take their records over into an account of their own');
    expect(page).toContain('href="/plans"');
  });
  it('says nothing more where the plan holds them, or before the people are known', () => {
    for (const [kept, limit] of [[1, 1], [3, 6], [null, 1], [3, null]] as const) {
      const page = draw(kept, limit);
      expect(page).not.toContain('Your plan is for one person');
      expect(page).toContain('See and add people');
    }
  });
});
