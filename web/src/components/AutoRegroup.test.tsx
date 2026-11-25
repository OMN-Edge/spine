import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { I18nProvider } from '../i18n';
import { RegroupToolbar, SortButton, type Regroup } from './AutoRegroup';

/** "Sort automatically": a quiet button beside "Delete this upload", with no line that suggests it, and the line above the documents only while it runs or once it found nothing. */
const idle = { job: null, suggestions: null, setSuggestions: () => undefined, error: '', working: false, start: async () => undefined, close: () => undefined, apply: async () => null, running: false } as unknown as Regroup;
const button = (locked: boolean, regroup: Regroup = idle) => renderToStaticMarkup(<I18nProvider><SortButton regroup={regroup} locked={locked} /></I18nProvider>);
const line = (regroup: Regroup = idle) => renderToStaticMarkup(<I18nProvider><RegroupToolbar regroup={regroup} pages={60} /></I18nProvider>);
const running = { ...idle, running: true, job: { status: 'running', step: 'checking', progress: 40, started_at: '' } } as Regroup;

describe('Sort automatically', () => {
  it('is a button that says what it does in its title, and nothing above the documents suggests it', () => {
    const html = button(false);
    expect(html).toContain('>Sort automatically</button>');
    expect(html).toContain('Nothing changes until you apply it');
    expect(html).not.toContain('disabled=""');
    expect(line()).toBe('');
  });

  it('waits, with the button off, while a change is not yet read again or the documents are being read', () => {
    expect(button(true)).toMatch(/<button[^>]*disabled=""[^>]*>Sort automatically<\/button>/);
  });

  it('says what it is doing and that it takes minutes while it runs, in place of the button', () => {
    expect(line(running)).toContain('Comparing 60 pages. This can take a few minutes.');
    expect(button(false, running)).toBe('');
  });
});
