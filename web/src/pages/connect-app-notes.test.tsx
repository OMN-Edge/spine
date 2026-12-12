import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { DrainNote } from './ConnectApp';
import SilentSignIn from './SilentSignIn';

/**
 * What the consent page tells a patient about what waited in the app's inbox, from what was counted (docs/integrations.md, "Signing in again without the
 * window"): that it was all taken in only when every delivery was, otherwise what was not, in the words each delivery was told in. And what the silent page shows
 * while it asks. The names are invented.
 */
Object.assign(globalThis, {
  document: { documentElement: { getAttribute: () => null } },
  window: { matchMedia: () => ({ matches: false }), location: { search: '' } },
});
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/\s+/g, ' ').trim();
const draw = (drained: Parameters<typeof DrainNote>[0]['drained']) => text(renderToStaticMarkup(<DrainNote drained={drained} app="Clinica Exemplu" />));

describe('what the consent page says of the inbox it is about to end', () => {
  it('says it is taking in while it does, and nothing when nothing waited', () => {
    expect(draw('running')).toContain('Taking in the visits Clinica Exemplu had waiting for you');
    expect(draw(null)).toBe('');
    expect(draw({ had: 0, left: 0, problems: 0, notes: [] })).toBe('');
  });

  it('says everything was taken in only when nothing is left and nothing was refused or kept for the person', () => {
    expect(draw({ had: 2, left: 0, problems: 0, notes: ['Clinica Exemplu sent 1 documents of a visit on 2026-12-09. They are being read.'] })).toBe('The visits Clinica Exemplu had waiting for you were taken in.');
  });

  it('does not say it when something was refused, taken in part or kept for the person, though nothing is left in the inbox: it says what was not, as each was told', () => {
    const shown = draw({ had: 2, left: 0, problems: 1, notes: ['Something sent to “Clinica Exemplu” was not signed by the clinic you connected, and was not taken in.'] });
    expect(shown).not.toContain('were taken in.');
    expect(shown).toContain('Not everything Clinica Exemplu had waiting for you was taken in:');
    expect(shown).toContain('was not signed by the clinic you connected');
  });

  it('warns that what is still waiting is lost, with what was said, when something is left or could not be found out', () => {
    for (const left of [1, null]) {
      const shown = draw({ had: 2, left, problems: 1, notes: ['1 file Clinica Exemplu sent could not be taken in.'] });
      expect(shown).toContain('what is still waiting is lost');
      expect(shown).toContain('could not be taken in.');
      expect(shown).not.toContain('were taken in.');
    }
    expect(draw({ had: 0, left: null, problems: 1, notes: [] })).toContain('what is still waiting is lost');
  });
});

describe('the silent page', () => {
  it('shows only that it is going back, while it asks', () => {
    const shown = text(renderToStaticMarkup(<MemoryRouter initialEntries={['/connect-app?prompt=none']}><SilentSignIn /></MemoryRouter>));
    expect(shown).toBe('Going back to the app…');
  });
});
