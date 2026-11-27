import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Episode } from '../api';
import { I18nProvider } from '../i18n';
import { useEpisodeName } from './episode';

/** One episode, one name: the timeline's filter, a document's line and a share's form name it from its papers, as the Episodes page does (T-87). */
function Name({ ep }: { ep: Episode }) {
  const nameOf = useEpisodeName([ep]);
  return <>{nameOf(ep)}</>;
}

describe('an episode’s name on any screen', () => {
  it('is what its papers say it was about, not the kinds of paper it holds', () => {
    const ep = {
      id: 'e1', title: '', state: 'confirmed', source: 'auto', created_at: '', document_ids: ['d1', 'd2'], first_date: '2025-06-01', last_date: '2025-06-03', provider: 'Spitalul Exemplu', kinds: ['consultation_note', 'discharge_note'],
      papers: [{ id: 'd1', title: 'Consultație: durere lombară', doc_type: 'consultation_note', provider: 'Spitalul Exemplu' }, { id: 'd2', title: 'Bilet de externare: colică renală stângă', doc_type: 'discharge_note', provider: 'Spitalul Exemplu' }],
    } as Episode;
    expect(renderToStaticMarkup(<I18nProvider><Name ep={ep} /></I18nProvider>)).toBe('Colică renală stângă · 1 Jun 2025 – 3 Jun 2025');
  });
});
