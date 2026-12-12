import { useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { DocumentHead, TranslationLine } from './DocumentHead';
import { DocumentVersions } from './DocumentVersions';
import { FieldRow, FieldsSection } from './FieldRow';
import PageTabs from './PageTabs';
import ChainList from './ChainList';
import DocumentViews from './DocumentViews';
import { useDetailSelection } from './useDetailSelection';
import type { useTranslation } from '../i18n/useTranslation';

/**
 * The parts of a document's page that the owner's page and a link's both draw (the review of 2026-12-06): one component each, so what one page's reader gets the
 * other's does too. Each test fails on the two copies there were before.
 */
const html = (node: JSX.Element) => renderToStaticMarkup(<MemoryRouter>{node}</MemoryRouter>);
const text = (markup: string) => markup.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/\s+/g, ' ');

describe('a detail’s row', () => {
  it('under a translation shows the original and marks a medicine to be checked against it, on the owner’s page as on a link (the owner’s had neither)', () => {
    const row = text(html(<FieldRow label="Medicine" stored="medication" value="Levotiroxină 50 µg" original="Levothyroxine 50 µg" critical check pageMarker={<span>p. 2</span>} />));
    expect(row).toContain('Check against the original');
    expect(row).toContain('Original: Levothyroxine 50 µg');
    // The owner's own marks stay: a value read without certainty, and the page it is on.
    expect(row).toContain('Check');
    expect(row).toContain('p. 2');
  });

  it('has its border before it is chosen, so choosing it changes a colour and moves nothing (the link’s row grew a pixel)', () => {
    const before = html(<FieldRow label="Sample date" stored="sample_date" value="x" onSelect={() => undefined} />);
    const after = html(<FieldRow label="Sample date" stored="sample_date" value="x" onSelect={() => undefined} selected />);
    expect(before).toMatch(/class="[^"]*\bborder\b[^"]*border-transparent/);
    expect(after).toMatch(/class="[^"]*\bborder\b[^"]*border-yellow-200[^"]*bg-yellow-50/);
    expect(after).toContain('aria-pressed="true"');
  });

  it('writes a date the reading stored as 2025-09-16 as the page writes dates', () => {
    expect(text(html(<FieldRow label="Sample date" stored="sample_date" value="2025-09-16" />))).toContain('16 Sept 2025');
  });
});

describe('the details’ part', () => {
  const fields = [{ id: 'a', group_no: null }, { id: 'b', group_no: 1 }, { id: 'c', group_no: 1 }];
  it('lists the single ones, then each group together, under the page’s own title', () => {
    const part = html(<FieldsSection fields={fields} title="Details" heading="h3" row={f => <i key={f.id}>{f.id}</i>} />);
    expect(part).toContain('<h3');
    expect(part).toContain('id="section-fields"');
    expect(text(part)).toMatch(/Details a b c/);
  });

  it('lists them on the owner’s page while nothing is being edited, where the page passes `false` for its form', () => {
    expect(text(html(<FieldsSection fields={fields} title="Extracted fields" heading="h2" empty="No fields extracted" row={f => <i key={f.id}>{f.id}</i>}>{false}</FieldsSection>))).toMatch(/Extracted fields a b c/);
  });

  it('says there are none where the page asks it to (the owner’s), and is left out where it does not (a link’s)', () => {
    expect(text(html(<FieldsSection fields={[]} title="Extracted fields" heading="h2" empty="No fields extracted" row={() => null} />))).toContain('No fields extracted');
    expect(html(<FieldsSection fields={[]} title="Details" heading="h3" row={() => null} />)).toBe('');
  });
});

const tr = (over: Partial<ReturnType<typeof useTranslation>>) => ({ translation: null, showing: false, active: false, translating: false, failed: false, partial: false, showOriginal: false, setShowOriginal: () => undefined, ...over }) as ReturnType<typeof useTranslation>;

describe('where a translation stands', () => {
  it('says that only part, or none, could be translated, on a link too (it said nothing there)', () => {
    expect(text(html(<TranslationLine tr={tr({ partial: true })} said="" />))).toContain('Only part of this document could be translated.');
    expect(text(html(<TranslationLine tr={tr({ failed: true })} said="" />))).toContain('Could not translate this document.');
  });

  it('keeps each page’s own words beside the switch, and turns while it is translating', () => {
    const shown = text(html(<TranslationLine tr={tr({ active: true, showing: true })} said="Machine translation from Romanian. The original document prevails: check it before relying on a detail." />));
    expect(shown).toContain('The original document prevails');
    expect(shown).toContain('Show original');
    expect(html(<TranslationLine tr={tr({ translating: true })} said="" />)).toContain('animate-spin');
  });
});

describe('the head of a document', () => {
  it('keeps the document’s own summary and notes under their translation, on the owner’s page as on a link (the owner’s had none)', () => {
    const head = text(html(<DocumentHead heading="h1" title="Blood count" byline="12 Mar 2026" tags={['Lab']} summary="Normal values." notes="Ask about iron." original={{ summary: 'Valori normale.', notes: 'De întrebat de fier.' }} />));
    expect(head).toContain('Original text Valori normale.');
    expect(head).toContain('Original text De întrebat de fier.');
  });

  it('says who sent it, and carries no AI label on a summary the clinic wrote, though its translation does', () => {
    const own = html(<DocumentHead heading="h1" title="Control" byline="20 Nov 2026" sentBy="Exemplu Dent" tags={[]} summary="Carie simplă pe 36." summaryBy="clinic" notes={null} />);
    expect(text(own)).toContain('Sent by Exemplu Dent');
    expect(own).not.toContain('Written by an AI model');
    const translated = html(<DocumentHead heading="h2" title="Control" byline="" tags={[]} summary="Simple caries on 36." summaryBy="clinic" notes={null} original={{ summary: 'Carie simplă pe 36.', notes: null }} />);
    expect(translated).toContain('Written by an AI model');
    expect(html(<DocumentHead heading="h1" title="Blood count" byline="" tags={[]} summary="Normal values." notes={null} />)).toContain('Written by an AI model');
  });

  it('is a first heading on the owner’s page and a second on a link’s, whose page has its own first', () => {
    expect(html(<DocumentHead heading="h1" title="Blood count" byline="" tags={[]} summary={null} notes={null} />)).toContain('<h1');
    expect(html(<DocumentHead heading="h2" title="Blood count" byline="" tags={[]} summary={null} notes={null} />)).toContain('<h2');
  });
});

describe('the buttons that turn the pages', () => {
  it('are named for a screen reader, mark the page shown, and say where a page is in the file, on a link too (only the owner’s said it, and neither named them)', () => {
    const tabs = html(<PageTabs pages={[{ id: 'p3', page_number: 3 }, { id: 'p4', page_number: 4 }]} current={1} onChoose={() => undefined} />);
    expect(tabs).toContain('aria-label="Page 1"');
    expect(tabs).toContain('title="Page 3 of the file"');
    expect(tabs).toMatch(/aria-label="Page 2" aria-current="true"/);
    expect(html(<PageTabs pages={[{ id: 'p1', page_number: 1 }]} current={0} onChoose={() => undefined} />)).toBe('');
  });
});

describe('the chain of a document', () => {
  it('names the other document with its date, since several share a title, on a link as on the owner’s page (the link named the title alone)', () => {
    const nodes = [{ id: 'a', title: 'Medical report', doc_date: '2026-03-03' }, { id: 'b', title: 'Medical report', doc_date: '2026-04-01' }];
    const chain = text(html(<ChainList nodes={nodes} edges={[{ from: 'a', to: 'b', kind: 'follow_up' as const }]} hereId="b" hrefOf={id => `?d=${id}`} nameOf={n => n.title} />));
    expect(chain).toContain('follow-up of Medical report · 3 Mar 2026');
  });

  it('puts the owner’s Remove after a link, and nothing on a link’s page', () => {
    const nodes = [{ id: 'a', doc_date: null }, { id: 'b', doc_date: null }];
    const edges = [{ from: 'a', to: 'b', kind: 'requests' as const }];
    expect(text(html(<ChainList nodes={nodes} edges={edges} hereId="b" hrefOf={id => id} nameOf={n => n.id} after={() => <button>Remove</button>} />))).toContain('Remove');
    expect(text(html(<ChainList nodes={nodes} edges={edges} hereId="b" hrefOf={id => id} nameOf={n => n.id} />))).not.toContain('Remove');
  });
});

describe('a detail chosen on a phone', () => {
  // A detail chosen as the page draws: the band of its page under it, whichever page uses the selection (the owner's showed it under results only).
  function Chosen({ src }: { src?: (id: string) => string }) {
    const place = { id: 'f1', page_id: 'p2', bbox_x0: 0.1, bbox_y0: 0.4, bbox_x1: 0.6, bbox_y1: 0.45 };
    const selection = useDetailSelection([{ id: 'p1', rotation: 0, page_number: 1 }, { id: 'p2', rotation: 0, page_number: 2 }], () => undefined, src);
    const [chosen, setChosen] = useState(false);
    if (!chosen) { setChosen(true); selection.choose(place); }
    return <>{`page ${selection.pageIdx + 1}`}{selection.band(place)}</>;
  }

  it('turns the paper to its page and shows the band of that page under it, from the owner’s pictures or the link’s', () => {
    const own = html(<Chosen />);
    expect(own).toContain('page 2');
    expect(own).toContain('data-testid="page-strip"');
    expect(html(<Chosen src={id => `/api/share/s/pages/${id}/image`} />)).toContain('page-strip');
  });
});

describe('the two views of a document on a phone', () => {
  it('are tabs a screen reader knows: each names its panel, which is named by it, and only the chosen one is reached by Tab', () => {
    const page = html(<DocumentViews view="read" onView={() => undefined} read={<p>read</p>} paper={<p>paper</p>} title="Blood count" byline="" />);
    const tabs = [...page.matchAll(/<button[^>]*role="tab"[^>]*>/g)].map(m => m[0]);
    expect(tabs).toHaveLength(2);
    for (const [tab, key] of [[tabs[0]!, 'read'], [tabs[1]!, 'paper']] as const) {
      const controls = /aria-controls="([^"]+)"/.exec(tab)![1];
      const own = /id="([^"]+)"/.exec(tab)![1];
      expect(controls.endsWith(key)).toBe(true);
      expect(page).toMatch(new RegExp('id="' + controls + '" role="tabpanel" aria-labelledby="' + own + '"'));
    }
    expect(tabs[0]).toContain('tabindex="0"');
    expect(tabs[1]).toContain('tabindex="-1"');
  });

  it('are no tabs where there is no paper to show', () => {
    expect(html(<DocumentViews view="read" onView={() => undefined} read={<p>read</p>} paper={null} title="" byline="" />)).not.toContain('tabpanel');
  });
});

describe('a visit a clinic corrected', () => {
  const older = { id: 'doc-v1', title: 'Control, dinte 36 (prima versiune)', doc_date: '2026-11-20' };
  const latest = { id: 'doc-v2', title: 'Control, dinte 36', doc_date: '2026-11-20' };

  it('shows the latest version its earlier ones, each a link to open it', () => {
    const shown = html(<DocumentVersions earlier={[older]} later={null} />);
    expect(text(shown)).toContain('Earlier versions of this visit');
    expect(text(shown)).toContain('Control, dinte 36 (prima versiune)');
    expect(shown).toContain('href="/documents/doc-v1"');
    expect(text(shown)).not.toContain('Replaced by a later version');
  });

  it('says on a replaced version that a later one replaced it, and where it is', () => {
    const shown = html(<DocumentVersions earlier={[]} later={latest} />);
    expect(text(shown)).toContain('Replaced by a later version of this visit.');
    expect(shown).toContain('href="/documents/doc-v2"');
    // A link made before it was replaced no longer shows it: said, since the owner may have one.
    expect(text(shown)).toContain('A link made before it was replaced no longer shows it');
    // Spine's own notice (a sky panel), not an amber callout.
    expect(shown).toContain('bg-sky-50');
    expect(shown).not.toContain('amber');
    expect(text(shown)).not.toContain('Earlier versions');
  });

  it('shows nothing for a document nobody corrected', () => {
    expect(html(<DocumentVersions earlier={[]} later={null} />)).toBe('');
    expect(html(<DocumentVersions />)).toBe('');
  });
});
