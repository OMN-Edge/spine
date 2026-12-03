import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { LinkWhy, Reminder } from '../api';
import { I18nProvider } from '../i18n';
import LinkWhyLine from '../components/LinkWhy';
import { passedRows, ReminderWords } from './Reminders';

const r = (id: string, text: string, due_on: string) => ({ id, text, due_on, status: 'passed', document_id: `d-${id}`, document_title: null, document_date: null }) as unknown as Reminder;

describe('what the papers asked for that has passed', () => {
  it('is newest first, and the same words for the same day are one row with how many papers asked it', () => {
    const rows = passedRows([r('a', 'Control la 6 luni', '2023-03-01'), r('b', 'Control la 6 luni', '2025-09-01'), r('c', 'control la 6 luni ', '2025-09-01'), r('d', 'Analize TSH', '2024-05-01')]);
    expect(rows.map(x => [x.row.id, x.count])).toEqual([['b', 2], ['d', 1], ['a', 1]]);
  });
});

describe('why two papers are linked', () => {
  it('says "the same day" for two papers of one day, not "0 days apart"', () => {
    const say = (why: LinkWhy) => renderToStaticMarkup(<I18nProvider><LinkWhyLine why={why} /></I18nProvider>);
    expect(say({ days_apart: 0 } as LinkWhy)).toContain('the same day');
    expect(say({ days_apart: 4 } as LinkWhy)).toContain('dates 4 days apart');
  });
});

describe('a reminder’s words', () => {
  const draw = (text: string, shown: string) => renderToStaticMarkup(<I18nProvider><ReminderWords text={text} shown={shown} className="x" /></I18nProvider>);
  it('are in the screen’s language, with the paper’s own behind "Show original", and only the words where they are the same', () => {
    const html = draw('Control la endocrinolog peste 3 luni', 'Endocrinology check-up in 3 months');
    expect(html).toContain('Endocrinology check-up in 3 months');
    expect(html).not.toContain('Control la endocrinolog');
    expect(html).toContain('Show original');
    expect(draw('Analize TSH', 'Analize TSH')).not.toContain('Show original');
  });
});
