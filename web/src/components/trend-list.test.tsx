import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import type { TrendName } from '../api';
import { axisFloor } from './TrendChart';
import { TestList } from './TrendViews';
import { HiddenTests, HideTest } from '../pages/Trends';

const test = (canonical: string, name: string, count: number): TrendName => ({ canonical, name, unit: 'ng/dL', count, latest_value_text: '1.1', latest_taken_on: '2026-01-01', latest_flag: null, numeric_count: count } as TrendName);
const rows = (html: string) => [...html.matchAll(/<span class="block text-sm font-medium text-gray-900 truncate">([^<]*)<\/span>/g)].map(m => m[1]);

describe('the Trends list', () => {
  it('is in the order of the names shown, and offers to join two rows shown under one name', () => {
    const names = [test('ft4', 'Free T4', 3), test('wbc', 'WBC count', 8), test('free t4', 'Free T4', 10), test('alt', 'ALT', 4)];
    const html = renderToStaticMarkup(<MemoryRouter><TestList names={names} hrefFor={c => `/trends?name=${c}`} onJoin={() => undefined} /></MemoryRouter>);
    expect(rows(html)).toEqual(['ALT', 'Free T4', 'Free T4', 'WBC count']);
    expect(html.match(/The same test\?/g)).toHaveLength(1);
    // A shared page lists them without the offer.
    expect(renderToStaticMarkup(<MemoryRouter><TestList names={names} hrefFor={c => c} /></MemoryRouter>)).not.toContain('The same test?');
  });

  it('puts two rows the archive asks about next to each other, with the question and "Different tests" between them', () => {
    const names = [test('free t4', 'Free T4', 5), test('alt', 'ALT', 4), test('ft4', 'FT4 (tiroxină liberă)', 2), test('glucose', 'Glucose', 6)];
    const asked = [{ id: 'test:free t4|ft4', a: 'free t4', b: 'ft4' }];
    const html = renderToStaticMarkup(<MemoryRouter><TestList names={names} hrefFor={c => c} onJoin={() => undefined} asked={asked} onDifferent={() => undefined} /></MemoryRouter>);
    expect(rows(html)).toEqual(['ALT', 'Free T4', 'FT4 (tiroxină liberă)', 'Glucose']);
    const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    expect(text).toMatch(/Free T4 .*The same test\? Show as one Different tests FT4/);
  });
});

describe('a test hidden from Trends', () => {
  const page = (el: React.ReactNode) => renderToStaticMarkup(<MemoryRouter>{el}</MemoryRouter>);
  const hidden = [{ ...test('temperature', 'temperatura', 2), hidden: true }];

  it('is folded at the end of the list with a way back, which someone who only reads does not get', () => {
    const html = page(<HiddenTests tests={hidden} label={n => n} onShow={() => undefined} />);
    expect(html).toContain('Hidden tests (1)');
    expect(html).toContain('href="/trends?name=temperature"');
    expect(html).toContain('aria-label="Show Temperatura in Trends"');
    expect(page(<HiddenTests tests={hidden} label={n => n} />)).not.toContain('<button');
    expect(page(<HiddenTests tests={[]} label={n => n} />)).toBe('');
  });

  it('is offered on a test’s page, and undone there', () => {
    expect(page(<HideTest canonical="temperature" hidden={false} onShown={() => undefined} />)).toContain('>Hide from Trends</button>');
    expect(page(<HideTest canonical="temperature" hidden onShown={() => undefined} />)).toContain('>Show in Trends</button>');
  });
});

describe('the axis of a graph', () => {
  it('does not go below zero for values that cannot, and does where a value is below zero', () => {
    expect(axisFloor(-0.5, [0.4, 1.2, 4.8])).toBe(0);
    expect(axisFloor(-2, [-1, 3])).toBe(-2);
    expect(axisFloor(2, [3, 5])).toBe(2);
  });
});

describe('words in the screen’s language', () => {
  it('starts a shown test’s name with a capital, and names a document’s language as the screens are written', async () => {
    const { languageName } = await import('../i18n/useTranslation');
    const { screensIn } = await import('../i18n');
    const html = renderToStaticMarkup(<MemoryRouter><TestList names={[test('weight', 'weight', 7)]} hrefFor={c => c} /></MemoryRouter>);
    expect(rows(html)).toEqual(['Weight']);
    // An Italian account reads English screens: "Translated from Romanian.", not "from rumeno".
    expect(languageName('ro', screensIn('it'))).toBe('Romanian');
  });

  it('never asks about two tests printed on one paper, however alike they are named (the two halves of a blood pressure)', () => {
    const bp = (canonical: string, count: number) => ({ ...test(canonical, 'TA', count), unit: 'mmHg' }) as TrendName;
    const names = [bp('blood pressure systolic', 10), bp('blood pressure diastolic', 10)];
    const html = renderToStaticMarkup(<MemoryRouter><TestList names={names} hrefFor={c => c} onJoin={() => undefined} apart={[['blood pressure diastolic', 'blood pressure systolic']]} /></MemoryRouter>);
    expect(html).not.toContain('The same test?');
  });
});
