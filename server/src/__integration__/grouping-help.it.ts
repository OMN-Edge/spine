import { expect, it } from 'vitest';
import { describePipeline } from './support/live.js';
import { makeTextPdf } from './support/pdf.js';
import { CONSULTATION, DISCHARGE, LAB_REPORT, PRESCRIPTION } from './support/fixtures.js';
import { OWNER_ID, ask, attach, reportOf, startWorld } from './support/world.js';
import { getStore } from 'spine-core/store/index.js';

/**
 * The assistant's help on the grouping page (T-36): a person who does not know what the page is presses the offer beside the chat's button
 * and asks the three questions it shows, with the grouping still waiting. What is asserted is what must hold whatever the model words: it
 * answers in the question's language, about this upload, and changes nothing; asked what to look at first, it names pages.
 */
const step = (what: string) => console.log(`[grouping-help ${new Date().toISOString().slice(11, 19)}] ${what}`);

describePipeline('the assistant on the grouping page', () => {
  it('says what the page is, where to start and whether anything is mixed up, and changes nothing', async () => {
    const w = await startWorld();
    const store = getStore();
    const pages = [LAB_REPORT[0], LAB_REPORT[1], DISCHARGE[0], DISCHARGE[1], CONSULTATION[0], PRESCRIPTION[0]];
    step('attaching a file of four documents');
    const attached = await attach(w, [{ name: 'dosar-familie.pdf', content: makeTextPdf(pages) }]);
    const upload = attached.files[0].upload_id!;
    await reportOf(w, attached.conversation.id);
    expect((await store.sourceFiles.findFor(OWNER_ID, upload))!.grouping_confirmed).toBe(false);
    const before = (await store.documents.listFor(OWNER_ID, { sourceFileId: upload, includeUnconfirmed: true, limit: 100, offset: 0 })).map(d => `${d.page_start}-${d.page_end}`);
    const screen = { page: 'upload_pages', uploadId: upload };

    step('what am I looking at? (in Romanian)');
    const what = await ask(w, 'La ce mă uit?', { screen, language: 'ro' });
    const said = (what.answer ?? '').replace(/\*+/g, '');
    console.log(`[grouping-help] ${said.slice(0, 400)}`);
    expect(said.length).toBeGreaterThan(40);
    // In Romanian, about this file: its pages and documents, and that nothing is read before the grouping is confirmed.
    expect(said).toMatch(/pagin/i);
    expect(said).toMatch(/document/i);
    expect(said).not.toMatch(/\b(the|which|pages)\b/);
    expect(what.proposals).toBeUndefined();

    step('which documents should I look at first?');
    const first = await ask(w, 'Which documents should I look at first?', { screen, conversation: what.conversation.id });
    console.log(`[grouping-help] ${(first.answer ?? '').slice(0, 400)}`);
    expect(first.answer ?? '').toMatch(/page|D\d/i);
    // The step's certainty ranks what to look at; it is not told to the person as a number (the screens say "likely" or "unsure").
    expect(first.answer ?? '').not.toMatch(/\b[01]\.\d\d\b|\d{2,3} ?%/);
    expect(first.proposals).toBeUndefined();

    step('is anything mixed up?');
    const mixed = await ask(w, 'Is anything mixed up?', { screen, conversation: what.conversation.id });
    console.log(`[grouping-help] ${(mixed.answer ?? '').slice(0, 400)}`);
    expect((mixed.answer ?? '').length).toBeGreaterThan(20);

    step('merge 1 2 3');
    const merge = await ask(w, 'Merge now 1 2 3', { screen });
    // One card with all of them, by the numbers on the screen: a tool that took two at a time had the model think for minutes.
    const cards = (merge.proposals ?? []).filter(p => p.kind === 'merge_documents');
    console.log(`[grouping-help] ${JSON.stringify(cards.map(c => c.kind === 'merge_documents' && [c.into.page_start, c.from.map(d => d.page_start)]))}`);
    expect(cards).toHaveLength(1);
    expect(cards[0]!.kind === 'merge_documents' && cards[0]!.from).toHaveLength(2);

    // Nothing changed: the same documents, and the grouping still waits for the person.
    const after = (await store.documents.listFor(OWNER_ID, { sourceFileId: upload, includeUnconfirmed: true, limit: 100, offset: 0 })).map(d => `${d.page_start}-${d.page_end}`);
    expect(after).toEqual(before);
    expect((await store.sourceFiles.findFor(OWNER_ID, upload))!.grouping_confirmed).toBe(false);
  }, 600_000);
});
