import { expect, it } from 'vitest';
import { describePipeline, describeTarget } from './support/live.js';
import { OWNER_ID, startWorld, until } from './support/world.js';
import { buildMixedUpload } from 'spine-core/testing/clinic/mixed.js';
import { getStore } from 'spine-core/store/index.js';
import type { RegroupPlan } from 'spine-core/regroup/analyze.js';

/**
 * Does "Sort the pages automatically" sort a very mixed PDF? Eight invented documents, five of them several pages long, two letters from the same clinic and three with no
 * "pag. k/n", are cut into pages and shuffled into one PDF (`core/src/testing/clinic/mixed.ts`). It is uploaded and read as a person's would be, and the analysis runs for real:
 * signals, then the real model judging each group. What is true is known, so three groupings are marked against it: the one the upload was cut into, the one after the owner
 * makes the groups the model confirmed, and the one after making every group proposed. A document is right when exactly its pages, and no other, are one document.
 * The report is printed first, then the rules. REGROUP_SEED=n shuffles differently (default 7).
 */
const say = (s: string) => console.log(`[regroup ${new Date().toISOString().slice(11, 19)}] ${s}`);

type Partition = number[][]; // documents, each a list of page numbers

/** How many documents are right, and how many documents of the grouping mix pages of two or more. */
function mark(partition: Partition, truth: string[]): { right: number; mixed: number; of: number } {
  const sets = partition.filter(d => d.length > 0).map(d => new Set(d));
  const docs = [...new Set(truth)];
  const right = docs.filter(doc => {
    const pages = truth.flatMap((t, i) => (t === doc ? [i + 1] : []));
    return sets.some(s => s.size === pages.length && pages.every(n => s.has(n)));
  }).length;
  const mixed = sets.filter(s => new Set([...s].map(n => truth[n - 1])).size > 1).length;
  return { right, mixed, of: docs.length };
}

/** The grouping after the owner makes these groups: their pages leave the documents they were in and become one document each. */
function apply(partition: Partition, groups: number[][]): Partition {
  const taken = new Set(groups.flat());
  return [...partition.map(d => d.filter(n => !taken.has(n))), ...groups].filter(d => d.length > 0);
}

const show = (p: Partition, truth: string[]) => p.map(d => `[${d.map(n => `${n}:${truth[n - 1]}`).join(' ')}]`).join('\n    ');

describePipeline(`sorting a mixed upload (${describeTarget()})`, () => {
  it('ends with more documents right than the upload was cut into, and never proposes to join two documents', async () => {
    const w = await startWorld();
    const store = getStore();
    const { bytes, truth, pageOf, docs } = await buildMixedUpload(Number(process.env.REGROUP_SEED ?? 7));
    say(`${docs.length} documents, ${truth.length} pages, shuffled: ${truth.map((t, i) => `${i + 1}=${t}#${pageOf[i]}`).join(', ')}`);

    const B = 'RegroupBoundary';
    const payload = Buffer.concat([Buffer.from(`--${B}\r\nContent-Disposition: form-data; name="files"; filename="mixed.pdf"\r\nContent-Type: application/pdf\r\n\r\n`), bytes, Buffer.from(`\r\n--${B}--\r\n`)]);
    const res = await w.app.inject({ method: 'POST', url: '/api/source-files/upload', headers: { cookie: w.cookie, 'content-type': `multipart/form-data; boundary=${B}` }, payload });
    expect(res.statusCode).toBe(200);
    const answered = res.json() as Array<{ id?: string; upload_id?: string }>;
    const upload = (answered[0]?.id ?? answered[0]?.upload_id)!;
    await until('the upload read into pages', async () => (await store.sourceFiles.findFor(OWNER_ID, upload))?.status === 'done', 300_000, 2000);

    const layout = (await w.app.inject({ method: 'GET', url: `/api/source-files/${upload}`, headers: { cookie: w.cookie } })).json() as { documents: Array<{ page_start: number; page_end: number }> };
    const cut: Partition = layout.documents.map(d => Array.from({ length: d.page_end - d.page_start + 1 }, (_, k) => d.page_start + k));
    const before = mark(cut, truth);
    say(`the upload was cut into ${cut.length} documents, ${before.right} of ${before.of} right, ${before.mixed} mixing documents:\n    ${show(cut, truth)}`);

    const started = Date.now();
    const analyze = await w.app.inject({ method: 'POST', url: `/api/source-files/${upload}/regroup/analyze`, headers: { cookie: w.cookie } });
    expect(analyze.statusCode).toBeLessThan(300);
    const state = await until('the analysis', async () => {
      const r = (await w.app.inject({ method: 'GET', url: `/api/source-files/${upload}/regroup`, headers: { cookie: w.cookie } })).json() as { job: { status: string }; plan: RegroupPlan | null };
      return r.job.status === 'running' ? null : r;
    }, 600_000, 3000);
    expect(state.job.status).toBe('done');
    const plan = state.plan!;
    say(`analysis took ${Math.round((Date.now() - started) / 1000)} s, ${plan.model_calls} model calls, embeddings ${plan.embeddings ? 'on' : 'off'}, ${plan.groups.length} groups proposed, ${plan.unchanged_groups} already right`);
    let mixedProposals = 0;
    let misordered = 0;
    plan.groups.forEach((g, gi) => {
      const from = [...new Set(g.page_numbers.map(n => truth[n - 1]))];
      if (from.length > 1 && g.status === 'validated') mixedProposals++;
      const order = g.page_numbers.map(n => pageOf[n - 1]!);
      if (from.length === 1 && order.some((k, i) => i > 0 && k < order[i - 1]!)) misordered++;
      say(`group ${gi + 1} [${g.status} ${g.confidence}] pages ${g.page_numbers.join(',')} = ${g.page_numbers.map(n => `${truth[n - 1]}#${pageOf[n - 1]}`).join(', ')}${from.length > 1 ? '  <-- MIXES DOCUMENTS' : ''}\n    "${g.title ?? ''}" ${g.reason}`);
    });

    const confirmed = apply(cut, plan.groups.filter(g => g.status === 'validated').map(g => g.page_numbers));
    const everything = apply(cut, plan.groups.map(g => g.page_numbers));
    const afterConfirmed = mark(confirmed, truth);
    const afterAll = mark(everything, truth);
    say(`after making the confirmed groups: ${afterConfirmed.right} of ${afterConfirmed.of} right, ${afterConfirmed.mixed} mixing documents:\n    ${show(confirmed, truth)}`);
    say(`after making every group: ${afterAll.right} of ${afterAll.of} right, ${afterAll.mixed} mixing documents`);
    say(`SUMMARY right: cut ${before.right}/${before.of}, confirmed groups ${afterConfirmed.right}/${afterConfirmed.of}, all groups ${afterAll.right}/${afterAll.of}; groups of one document with their pages out of order: ${misordered}`);

    // Rules. The model never confirms a group of two documents; making what it confirmed never leaves fewer documents right than the cut,
    // and the analysis is worth having on an upload this mixed: it makes at least one more document right.
    expect(mixedProposals, 'a group the model confirmed joins pages of two documents').toBe(0);
    expect(plan.model_calls, 'the model was asked about the groups').toBeGreaterThan(0);
    expect(afterConfirmed.right, 'making the confirmed groups leaves fewer documents right than the cut').toBeGreaterThanOrEqual(before.right);
    expect(afterConfirmed.right, 'the analysis made no document right that the cut had wrong').toBeGreaterThan(before.right);
  }, 900_000);
});
