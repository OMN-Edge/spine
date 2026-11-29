import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SelfQuestionView } from './SelfQuestion';
import type { Person } from '../profiles';

describe('which person is the account holder', () => {
  it('offers the account’s own people, not those let in by others, and adding oneself', () => {
    const people = [{ id: 'a', name: 'Ana' }, { id: 'b', name: 'Me' }, { id: 'grant:x', name: 'Bunica', shared: { owner: 'o@example.test', role: 'guardian' } }] as Person[];
    const page = renderToStaticMarkup(<SelfQuestionView people={people} busy={false} onPick={() => undefined} />);
    expect(page).toContain('Which of these is you?');
    expect(page).toContain('>Ana<');
    expect(page).not.toContain('Bunica');
    expect(page).toContain('Add me');
    expect(page).toContain('in place of your email address');
  });
});
