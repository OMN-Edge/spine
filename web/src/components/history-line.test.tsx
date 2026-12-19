import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { HistoryLine } from './AppsCard';

Object.assign(globalThis, {
  document: { documentElement: { getAttribute: () => null } },
  window: { matchMedia: () => ({ matches: false }), location: { search: '' } },
});
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/\s+/g, ' ');
const draw = (history: Parameters<typeof HistoryLine>[0]['history']) => renderToStaticMarkup(<HistoryLine history={history} onOpen={() => undefined} />);

// Where an app's window for sending the patient's history stands, under Account (docs/integrations.md, "Sending a history"). Times and hours are invented.
describe('the patient\'s button for sending their history', () => {
  it('offers the button, and says for how many hours, where a window may be opened', () => {
    const html = draw({ open_until: null, may_open: true, next_at: null, hours: 24 });
    expect(text(html)).toContain('Allow it to send my history now');
    expect(text(html)).toContain('for 24 hours');
    expect(html).toContain('<button');
  });

  it('says until when it may send, and offers no button, while a window is open', () => {
    const html = draw({ open_until: '2026-12-13T10:00:00.000Z', may_open: false, next_at: null, hours: 24 });
    expect(text(html)).toContain('It may send your history until');
    expect(html).not.toContain('<button');
  });

  it('says when it may be allowed again, and offers no button, within a day of one beginning', () => {
    const html = draw({ open_until: null, may_open: false, next_at: '2026-12-14T10:00:00.000Z', hours: 24 });
    expect(text(html)).toContain('You can allow it to send your history again after');
    expect(html).not.toContain('<button');
  });

  it('says nothing for a connection with no open inbox, or a server that has no window', () => {
    expect(draw(null)).toBe('');
    expect(draw(undefined)).toBe('');
    expect(draw({ open_until: null, may_open: false, next_at: null, hours: 0 })).toBe('');
  });
});
