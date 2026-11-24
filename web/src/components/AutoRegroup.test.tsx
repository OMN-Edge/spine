import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { I18nProvider } from '../i18n';
import { RegroupToolbar, type Regroup } from './AutoRegroup';

/** The line above the documents that starts "Sort automatically": the button, and that it waits while something else is going on. */
const idle = { job: null, suggestions: null, setSuggestions: () => undefined, error: '', working: false, start: async () => undefined, close: () => undefined, apply: async () => null, running: false } as unknown as Regroup;
const line = (locked: boolean, regroup: Regroup = idle) => renderToStaticMarkup(<I18nProvider><RegroupToolbar regroup={regroup} locked={locked} /></I18nProvider>);

describe('the Sort automatically line', () => {
  it('offers the button and says what it does in its title', () => {
    const html = line(false);
    expect(html).toContain('>Sort automatically</button>');
    expect(html).toContain('Nothing changes until you apply it');
    expect(html).not.toContain('disabled=""');
  });

  it('waits, with the button off, while a change is not yet read again or the documents are being read', () => {
    expect(line(true)).toMatch(/<button[^>]*disabled=""[^>]*>Sort automatically<\/button>/);
  });

  it('shows how far the search is while it runs, in place of the button', () => {
    const html = line(false, { ...idle, running: true, job: { status: 'running', step: 'checking', progress: 40, started_at: '' } } as Regroup);
    expect(html).toContain('Looking for the documents… 40%');
    expect(html).not.toContain('Sort automatically</button>');
  });
});
