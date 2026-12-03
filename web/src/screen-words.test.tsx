import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { STARTER_TAGS } from 'spine-core/tags';
import { ChipPicker, typedValue } from './components/Combobox';
import ManageList from './components/ManageList';
import LinkWhyLine from './components/LinkWhy';
import { STARTER_TAG_NAMES, tagName, tagOptions } from './titles';
import ro from './i18n/ro.json';
import fr from './i18n/fr.json';
import de from './i18n/de.json';

/**
 * The nine tags every account starts with are the app's own words, so a screen shows them in its language; a tag the owner or the model made is
 * shown as written. Nothing stored changes: a list offers the shown name and keeps the stored one, which is what is filtered by and saved.
 */
const inRomanian = (english: string) => (ro as Record<string, string>)[english] ?? english;
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

describe('a tag every account starts with', () => {
  it('has a name in words, written in each language of the screens', () => {
    for (const tag of STARTER_TAGS) {
      const english = STARTER_TAG_NAMES[tag];
      expect(english, tag).toBeTruthy();
      for (const words of [ro, fr, de] as Array<Record<string, string>>) expect(words[english!], `${tag}: ${english}`).toBeTruthy();
    }
  });

  it('is offered under the name the screen shows, in that name’s order, and kept under the stored one', () => {
    const options = tagOptions(['follow-up-needed', 'lab', 'medication', 'spital exemplu'], inRomanian);
    expect(options).toEqual([
      { value: 'lab', label: 'Analize de laborator' },
      { value: 'medication', label: 'Medicație' },
      { value: 'follow-up-needed', label: 'Necesită control' },
      { value: 'spital exemplu', label: 'spital exemplu' },
    ]);
  });

  it('typed as it is shown is that tag, not a second one beside it', () => {
    const options = tagOptions(['medication', 'lab'], inRomanian);
    expect(typedValue(options, ' medicatie ')).toBe('medication');
    expect(typedValue(options, 'Analize de laborator')).toBe('lab');
    expect(typedValue(options, 'tiroidă')).toBe('tiroidă');
  });

  it('is drawn by that name on a document being edited, where the chip’s cross names it too', () => {
    const html = renderToStaticMarkup(<ChipPicker options={tagOptions(['medication', 'lab'], inRomanian)} value={['medication', 'tiroidă']} onChange={() => undefined} newLabel={name => name} />);
    expect(text(html)).toContain('Medicație');
    expect(text(html)).toContain('tiroidă');
    expect(html).toContain('aria-label="Remove Medicație"');
    expect(text(html)).not.toContain('medication');
  });

  it('is drawn by that name in the library’s list', () => {
    const items = ['medication', 'tiroidă'].map(name => ({ key: name, name, label: tagName(name, inRomanian), count: '2' }));
    const shown = text(renderToStaticMarkup(<ManageList items={items} filterLabel="Filter" removeLabel="Remove" removeWarning={() => ''} onRename={async () => ''} onRemove={async () => ''} empty="" />));
    expect(shown).toContain('Medicație');
    expect(shown).toContain('tiroidă');
    expect(shown).not.toContain('medication');
  });

  it('heads the library’s rows with a capital, the tags in use before a starter tag no document has (F-24)', async () => {
    const { tagRows } = await import('./pages/Library');
    const rows = tagRows([{ id: 1, name: 'allergy', document_count: 0 }, { id: 2, name: 'kidney stones', document_count: 3 }, { id: 3, name: 'cardiology', document_count: 2 }], english => english, text => text, n => String(n));
    expect(rows.map(r => r.label)).toEqual(['Cardiology', 'Kidney stones', 'Allergy']);
    expect(rows.map(r => r.name)).toEqual(['cardiology', 'kidney stones', 'allergy']);
  });

  it('is named in words where two documents are said to share it', () => {
    expect(text(renderToStaticMarkup(<LinkWhyLine why={{ tags: ['follow-up-needed', 'tiroidă'] } as never} />))).toBe('same tags: Follow-up needed, tiroidă');
  });
});

/** A document's page has both buttons side by side: "Review" (the owner checks what was read) and "Read again" (the reading is done once more). */
describe('checking a document and reading it again', () => {
  it('are two different words in every language of the screens', () => {
    for (const words of [ro, fr, de] as Array<Record<string, string>>) {
      expect(words['Review']).toBeTruthy();
      expect(words['Review']).not.toBe(words['Read again']);
      expect(words['Reviewed']).not.toBe(words['Read again']);
    }
  });
});
