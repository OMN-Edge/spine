import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import type { Episode } from '../api';
import { I18nProvider } from '../i18n';
import { EpisodeCard } from './Episodes';

/** A confirmed episode's name is text that wraps (a one-line box cut a phone's name after its first date); pressed, it is the box to rename it in. */
describe('a confirmed episode’s name', () => {
  it('is shown whole as text, not as a box’s placeholder', () => {
    const ep = { id: 'e1', title: null, state: 'confirmed', source: 'proposal', document_ids: [] } as unknown as Episode;
    const name = 'Gastroenterologie, tiroidită cronică autoimună și anemie feriprivă · 26.02.2021 – 22.03.2021';
    const html = renderToStaticMarkup(<MemoryRouter><I18nProvider><EpisodeCard ep={ep} name={name} docs={[]} byId={new Map()} onChange={() => undefined} /></I18nProvider></MemoryRouter>);
    expect(html).toMatch(new RegExp(`<button[^>]*>${name}</button>`));
    expect(html).not.toContain('placeholder=');
  });
});
