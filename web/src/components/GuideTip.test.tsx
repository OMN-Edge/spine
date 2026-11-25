import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { demoTargets, FirstSteps, needsName, stepsDone, TryItCard } from './GuideTip';

Object.assign(globalThis, {
  document: { documentElement: { getAttribute: () => null } },
  window: { matchMedia: () => ({ matches: false }), location: { search: '' } },
});
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/\s+/g, ' ');
const none = { uploads: 0, grouping_confirmed: 0, grouping_waiting: 0, reviewed: 0, shares: 0 };

describe('the first steps', () => {
  it('tick in order: a share does not show as done above steps that are not', () => {
    expect(stepsDone({ uploads: 0, reviewed: 0, shares: 1 })).toEqual([false, false, false]);
    expect(stepsDone({ uploads: 38, reviewed: 0, shares: 1 })).toEqual([true, false, false]);
  });

  it('are all done once each has been', () => {
    expect(stepsDone({ uploads: 2, reviewed: 1, shares: 1 })).toEqual([true, true, true]);
  });
});

describe('asking for the name', () => {
  it('is for the account\'s own first records while they are still called Me, and for no one else', () => {
    expect(needsName({ name: 'Me' })).toBe(true);
    expect(needsName({ name: 'Ana Exemplu' })).toBe(false);
    // Records another account keeps for this one are not named here.
    expect(needsName({ name: 'Me', shared: { owner: 'x@example.org' } })).toBe(false);
    expect(needsName(undefined)).toBe(false);
  });
});

describe('the Get started card', () => {
  const draw = (own: { name: string } | null, progress = none) =>
    renderToStaticMarkup(<MemoryRouter><FirstSteps own={own} progress={progress} onHide={() => undefined} saveName={() => Promise.resolve()} /></MemoryRouter>);

  it('asks whose documents these are in place, with a labelled field, and sends nobody to the emergency card for it', () => {
    const html = draw({ name: 'Me' });
    expect(html).toMatch(/<label for="[^"]+"[^>]*>Whose documents are these\?<\/label>/);
    expect(html).toMatch(/<input[^>]*placeholder="Your name"/);
    expect(text(html)).toContain('Save');
    expect(html).not.toContain('/emergency');
    // The step after it is named and not yet offered: one thing to do at a time.
    expect(text(html)).toContain('Add your first document');
    expect(html).not.toContain('href="/upload"');
  });

  it('offers the first document once the name is said, with no arrow after the link', () => {
    const html = draw({ name: 'Ana Exemplu' });
    expect(html).not.toContain('<input');
    expect(html).toContain('href="/upload"');
    expect(html).not.toContain('→');
  });

  it('has no step about a name where the open records are another account\'s', () => {
    const html = draw(null);
    expect(text(html)).not.toContain('Whose documents are these?');
    expect(html).toContain('href="/upload"');
  });

  it('sends a person whose pages are waiting to be grouped to the grouping, not to an empty review', () => {
    expect(draw({ name: 'Ana Exemplu' }, { ...none, uploads: 1, grouping_waiting: 1 })).toContain('href="/upload#grouping"');
  });
});

describe('what the demo offers to try', () => {
  const documents = [
    { id: 'old-lab', doc_type: 'lab_result', doc_date: '2025-02-17' },
    { id: 'letter', doc_type: 'discharge_summary', doc_date: '2025-12-01' },
    { id: 'new-lab', doc_type: 'lab_result', doc_date: '2025-11-24' },
    { id: 'undated-lab', doc_type: 'lab_result', doc_date: null },
  ];

  it('is the latest blood test and the value with the most results, from the records that are there', () => {
    const names = [{ canonical: 'ldl', numeric_count: 2 }, { canonical: 'tsh', numeric_count: 3 }, { canonical: 'ft4', numeric_count: 3 }];
    expect(demoTargets(documents, names)).toEqual({ document: 'new-lab', value: 'tsh' });
  });

  it('offers no chart of a value that has fewer than three results, and no document where there is no blood test', () => {
    expect(demoTargets([documents[1]!], [{ canonical: 'ldl', numeric_count: 2 }])).toEqual({ document: null, value: null });
  });

  const draw = (props: { document: string | null; value: string | null; uploads: { uploads: number; pages: number } | null }) =>
    renderToStaticMarkup(<MemoryRouter><TryItCard {...props} onHide={() => undefined} /></MemoryRouter>);

  it('has a line for each thing the demo can do, each a link to it, and says where sharing is', () => {
    const html = draw({ document: 'new-lab', value: 'tsh', uploads: { uploads: 3, pages: 5 } });
    const shown = text(html);
    expect(html).toContain('href="/documents/new-lab"');
    expect(html).toContain('href="/trends?name=tsh"');
    expect(html).toContain('href="/upload"');
    expect(shown).toContain('Open a blood test and see what was read from it');
    expect(shown).toContain('Follow one value from one blood test to the next');
    expect(shown).toContain('Add a document of your own: up to 3 files, 5 pages of each');
    expect(shown).toContain('Sharing needs an account, so it is not in the demo.');
    expect(html).toContain('href="/how-it-works#sharing"');
    // The demo has no assistant (its relay answers no question), so the card offers none.
    expect(shown).not.toMatch(/\bAsk\b/);
  });

  it('leaves out a line whose target is not there, and the upload where the demo takes none', () => {
    const html = draw({ document: null, value: null, uploads: null });
    expect(html).not.toContain('href="/documents/');
    expect(html).not.toContain('href="/trends');
    expect(html).not.toContain('href="/upload"');
    expect(text(html)).toContain('Try it');
  });
});
