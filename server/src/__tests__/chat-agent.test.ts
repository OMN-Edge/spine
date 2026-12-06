import { ModelUnreachableError } from 'spine-core/llm/availability.js';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { v4 as uuidv4 } from 'uuid';
import { BaseChatModel, type BaseChatModelParams } from '@langchain/core/language_models/chat_models';
import { AIMessage, type BaseMessage } from '@langchain/core/messages';
import type { ChatResult } from '@langchain/core/outputs';
import { buildTestApp, loginAs, loginSession } from './helpers/app.js';
import { OWNER_ID, createTestUser, seedDocument } from './helpers/seed.js';
import { getStore } from 'spine-core/store/index.js';
import { resetChatLlm, type ChatLlm } from 'spine-core/llm/index.js';
import { NEEDS_PLAN, TOOL_KINDS, splitCitations, toKnownSections, withoutBareLabels } from 'spine-core/chat/agent.js';
import { checkScreen } from 'spine-core/chat/screen.js';

/**
 * The chat as an agent. The model is a scripted stand-in that asks for the tool calls a test gives it and then answers, so
 * these tests cover what is ours: what a tool can reach, what the loop is allowed to do, and how the answer is tied back.
 */
type Step = { tools: Array<{ name: string; args: Record<string, unknown> }> } | { say: string };

class ScriptedModel extends BaseChatModel {
  seen: BaseMessage[][] = [];
  bound: string[] = [];
  private i = 0;
  constructor(private steps: Step[], params: BaseChatModelParams = {}) { super(params); }
  _llmType() { return 'scripted'; }
  bindTools(tools: Array<{ name: string }>) { this.bound = tools.map(t => t.name); return this; }
  async _generate(messages: BaseMessage[]): Promise<ChatResult> {
    this.seen.push(messages);
    const step = this.steps[Math.min(this.i++, this.steps.length - 1)];
    const message = 'say' in step
      ? new AIMessage(step.say)
      : new AIMessage({ content: '', tool_calls: step.tools.map((t, n) => ({ id: `call-${this.i}-${n}`, name: t.name, args: t.args, type: 'tool_call' as const })) });
    return { generations: [{ text: typeof message.content === 'string' ? message.content : '', message }] };
  }
}

let model: ScriptedModel;
const llmWith = (m: ScriptedModel | null) => ({ agentModel: () => m, answerQuestion: async () => ({ answer: 'from the fixed pipeline', sources: [] }) }) as unknown as ChatLlm;

let app: Awaited<ReturnType<typeof buildTestApp>>;
let cookie: string;
let otherId: string;
beforeAll(async () => {
  app = await buildTestApp();
  cookie = await loginSession(app);
  otherId = (await createTestUser('other@spine.test')).id;
  void loginAs;
});
afterAll(async () => { await app.close(); });
beforeEach(async () => {
  for (const userId of [OWNER_ID, otherId]) for (const f of await getStore().sourceFiles.listFor(userId)) await getStore().sourceFiles.delete(userId, f.id);
});
afterEach(() => {
  resetChatLlm();
});

const ask = (body: unknown) => app.inject({ method: 'POST', url: '/api/chat', payload: body as object, headers: { cookie } });
async function doc(title: string, summary: string, userId = OWNER_ID, date = '2026-01-10', docType: 'lab_result' | 'consultation_note' = 'lab_result') {
  const d = await seedDocument({ userId, docType, docDate: date, provider: null, aiSummary: summary });
  await getStore().documents.update(userId, d.id, { title });
  return d;
}
async function result(documentId: string, pageId: string | null, canonical: string, value: string, date: string, userId = OWNER_ID) {
  await getStore().measurements.create(userId, { id: uuidv4(), documentId, pageId: pageId!, name: 'Hemoglobina', canonical, valueText: value, valueNum: Number(value), unit: 'g/dL', refLow: 12, refHigh: 16, flag: null, takenOn: date, sourceSnippet: null, bbox: null, confidence: 1 });
}
const toolOutputs = (m: ScriptedModel) => m.seen.at(-1)!.filter(x => x.getType() === 'tool').map(x => String(x.content));

describe('the agent decides what to look up', () => {
  it('searches, opens what it found, and answers with citations tied back to documents', async () => {
    const d = await doc('Blood count', 'Complete blood count');
    await result(d.id, d.pageId, 'hemoglobin', '13.5', '2026-01-10');
    model = new ScriptedModel([
      { tools: [{ name: 'search_documents', args: { query: 'blood count' } }] },
      { tools: [{ name: 'get_document', args: { label: 'D1' } }] },
      { say: 'Your haemoglobin was 13.5 g/dL on 2026-01-10 [D1.results], [D1, D9].' },
    ]);
    resetChatLlm(llmWith(model));
    const res = await ask({ question: 'what was my haemoglobin?' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.answer).toBe('Your haemoglobin was 13.5 g/dL on 2026-01-10 [D1.results], [D1][D9].');
    // D9 was never shown to the model; D1.results was, by get_document.
    expect(body.sources).toEqual([
      { label: 'D1.results', id: d.id, title: 'Blood count', doc_type: 'lab_result', doc_date: '2026-01-10', section: 'results' },
      { label: 'D1', id: d.id, title: 'Blood count', doc_type: 'lab_result', doc_date: '2026-01-10' },
    ]);
    expect(body.looked).toEqual(['searched “blood count”', 'opened D1']);
    expect(toolOutputs(model).join('\n')).toMatch(/Hemoglobina: 13\.5 g\/dL/);
    expect([...model.bound].sort()).toEqual(Object.keys(TOOL_KINDS).sort());
  });

  it('sends back every document it was given that the answer does not cite, marked as read, so the page can list it', async () => {
    const a = await doc('Blood count', 'Complete blood count', OWNER_ID, '2026-01-10');
    const b = await doc('Control', 'Control blood count', OWNER_ID, '2026-04-10');
    model = new ScriptedModel([
      { tools: [{ name: 'search_documents', args: { query: 'blood count' } }] },
      { say: 'Your last blood count was in April [D2].' },
    ]);
    resetChatLlm(llmWith(model));
    const sources = (await ask({ question: 'when was my last blood count?' })).json().sources as Array<{ id: string; read?: true }>;
    expect(sources.filter(x => !x.read).map(x => x.id)).toEqual([b.id]);
    expect(sources.filter(x => x.read).map(x => x.id)).toEqual([a.id]);
  });

  it('keeps nothing of one question for the next, though the graph is built once', async () => {
    await doc('Alpha report', 'alpha findings');
    model = new ScriptedModel([
      { tools: [{ name: 'search_documents', args: { query: 'alpha' } }] },
      { say: 'First.' },
      // A new question: D1 was only a label of the one before.
      { tools: [{ name: 'get_document', args: { label: 'D1' } }] },
      { say: 'Second.' },
    ]);
    resetChatLlm(llmWith(model));
    expect((await ask({ question: 'alpha?' })).statusCode).toBe(200);
    expect((await ask({ question: 'and D1?' })).statusCode).toBe(200);
    expect(toolOutputs(model).at(-1)).toMatch(/There is no document D1/);
  });

  it('answers a question about the screen without any tool, with the document on screen in sections', async () => {
    const d = await doc('Blood count', 'Complete blood count');
    await result(d.id, d.pageId, 'hemoglobin', '13.5', '2026-01-10');
    model = new ScriptedModel([{ say: 'It is a blood count [D1.summary].' }]);
    resetChatLlm(llmWith(model));
    const res = await ask({ question: 'what is this?', screen: { page: 'document', documentId: d.id } });
    expect(res.statusCode).toBe(200);
    const sent = model.seen[0].map(m => String(m.content)).join('\n');
    expect(sent).toContain('[S0]');
    expect(sent).toContain('The document on screen is D1');
    expect(sent).toMatch(/\[D1\.results\]\nHemoglobina: 13\.5/);
    expect(res.json().sources).toMatchObject([{ label: 'D1.summary', section: 'summary', id: d.id }]);
    expect(res.json().looked).toEqual([]);
  });

  it('tells the model where the person is and whom they can write to, the people who run Spine and never a doctor of theirs', async () => {
    await doc('Blood count', 'Complete blood count');
    model = new ScriptedModel([{ say: 'Write to them.' }]);
    resetChatLlm(llmWith(model));
    expect((await ask({ question: 'who can I talk to?', screen: { page: 'reminders', support: 'support@example.org' } })).statusCode).toBe(200);
    const sent = model.seen[0].map(m => String(m.content)).join('\n');
    expect(sent).toContain('The person is looking at the Reminders page.');
    expect(sent).toContain('To reach the people who run Spine, the person writes to support@example.org.');
    model = new ScriptedModel([{ say: 'None.' }]);
    resetChatLlm(llmWith(model));
    expect((await ask({ question: 'who can I talk to?', screen: { page: 'people' } })).statusCode).toBe(200);
    expect(model.seen[0].map(m => String(m.content)).join('\n')).toContain('This Spine names no address for the people who run it.');
    expect(checkScreen({ page: 'card', support: 'x'.repeat(201) })).toMatch(/support/);
    // The screen's controls, in the screens' own words, reach the model as a list it names a button from.
    model = new ScriptedModel([{ say: 'Press „Link nou”.' }]);
    resetChatLlm(llmWith(model));
    expect((await ask({ question: 'where do I press?', screen: { page: 'share', controls: 'button "Link nou", the main button (filled) (first screen)' } })).statusCode).toBe(200);
    expect(model.seen[0].map(m => String(m.content)).join('\n')).toContain('What is on the screen to press, top to bottom (the words in quotes are exactly what the screen shows):\nbutton "Link nou"');
    expect(checkScreen({ page: 'share', controls: 'x'.repeat(3001) })).toMatch(/controls/);
    // On a Spine that sells no plans, the help the model reads says nothing of plans.
    model = new ScriptedModel([{ tools: [{ name: 'explain_spine', args: { topic: 'plans' } }] }, { say: 'Nothing is paid.' }]);
    resetChatLlm(llmWith(model));
    expect((await ask({ question: 'do I have to pay?', screen: { page: 'account', plans: false } })).statusCode).toBe(200);
    expect(toolOutputs(model).at(-1)).toContain('This Spine sells no plans');
    expect(checkScreen({ page: 'account', plans: 'yes' })).toMatch(/plans/);
    // The help's names in the reader's words reach the model, for a button on another page.
    model = new ScriptedModel([{ say: 'Apasă „Ai uitat parola?”.' }]);
    resetChatLlm(llmWith(model));
    expect((await ask({ question: 'am uitat parola', screen: { page: 'account', names: 'Forgot your password? = Ai uitat parola?' } })).statusCode).toBe(200);
    expect(model.seen[0].map(m => String(m.content)).join('\n')).toContain('(English = theirs): Forgot your password? = Ai uitat parola?.');
  });

  it('can reach only the signed-in person’s shown documents, and never by id', async () => {
    const mine = await doc('Cholesterol mine', 'My cholesterol panel');
    await doc('Cholesterol theirs', 'Cholesterol of someone else', otherId);
    const hidden = await doc('Cholesterol hidden', 'Hidden by the owner');
    await getStore().pages.setHiddenForDocument(OWNER_ID, hidden.id, true);
    const waiting = await doc('Cholesterol waiting', 'In an unconfirmed upload');
    await getStore().sourceFiles.setGroupingConfirmed(OWNER_ID, waiting.sourceFileId, false);
    model = new ScriptedModel([
      { tools: [{ name: 'search_documents', args: { query: 'cholesterol' } }, { name: 'get_document', args: { label: mine.id } }, { name: 'get_document', args: { label: 'D44' } }] },
      { say: 'done' },
    ]);
    resetChatLlm(llmWith(model));
    await ask({ question: 'cholesterol' });
    const out = toolOutputs(model).join('\n');
    expect(out).toContain('Cholesterol mine');
    for (const other of ['theirs', 'hidden', 'waiting']) expect(out).not.toContain(`Cholesterol ${other}`);
    // A real document id is not a label, and a label it was never given opens nothing.
    expect(out).toContain(`There is no document ${mine.id}`);
    expect(out).toContain('There is no document D44');
  });

  it('gives a test’s values over time with their documents, and lists the tests', async () => {
    const a = await doc('Blood count', 'Complete blood count', OWNER_ID, '2026-01-10');
    const b = await doc('Control', 'Control blood count', OWNER_ID, '2026-04-10');
    await result(a.id, a.pageId, 'hemoglobin', '13.5', '2026-01-10');
    await result(b.id, b.pageId, 'hemoglobin', '12.1', '2026-04-10');
    model = new ScriptedModel([{ tools: [{ name: 'list_tests', args: {} }, { name: 'get_test_series', args: { test: 'hemoglobin' } }] }, { say: 'It fell [D1][D2].' }]);
    resetChatLlm(llmWith(model));
    const res = await ask({ question: 'how did my hemoglobin change?' });
    const out = toolOutputs(model).join('\n');
    expect(out).toMatch(/hemoglobin\): 2 values, latest 12\.1 g\/dL on 2026-04-10/);
    expect(out).toMatch(/2026-01-10: 13\.5 g\/dL \[D1\]\n2026-04-10: 12\.1 g\/dL \[D2\]/);
    expect(res.json().sources.map((s: { id: string }) => s.id).sort()).toEqual([a.id, b.id].sort());
  });

  it('follows the connections of a document', async () => {
    const consult = await doc('Cardiology visit', 'Recommended tests: lipid panel', OWNER_ID, '2026-03-01', 'consultation_note');
    const lab = await doc('Lipid panel', 'Cholesterol results', OWNER_ID, '2026-03-20');
    await getStore().links.add(OWNER_ID, { from_document_id: consult.id, to_document_id: lab.id, kind: 'requests', source: 'owner', state: 'confirmed', reason: null }, '2026-04-01T00:00:00Z');
    model = new ScriptedModel([
      { tools: [{ name: 'search_documents', args: { query: 'lipid' } }] },
      { tools: [{ name: 'get_connected_documents', args: { label: 'D1' } }] },
      { say: 'The cardiologist asked for it.' },
    ]);
    resetChatLlm(llmWith(model));
    await ask({ question: 'lipid panel' });
    expect(toolOutputs(model).join('\n')).toMatch(/D\d asked for D\d/);
  });
});

describe('what is on screen', () => {
  it('lists only the shown documents of the signed-in person, and says what the screen is', async () => {
    const mine = await doc('Blood count', 'Complete blood count');
    const theirs = await doc('Their blood count', 'Complete blood count', otherId);
    const hidden = await doc('Hidden count', 'Hidden by the owner');
    await getStore().pages.setHiddenForDocument(OWNER_ID, hidden.id, true);
    model = new ScriptedModel([{ say: 'fine' }]);
    resetChatLlm(llmWith(model));
    await ask({ question: 'what is on this page?', screen: { page: 'timeline', documentIds: [mine.id, theirs.id, hidden.id], filters: { doc_type: 'lab_result' } } });
    const sent = model.seen[0].map(m => String(m.content)).join('\n');
    expect(sent).toContain('the Timeline');
    expect(sent).toContain('doc_type = lab_result');
    expect(sent).toContain('D1: Blood count');
    expect(sent).not.toContain('Their blood count');
    expect(sent).not.toContain('Hidden count');
  });

  it('shows an upload’s grouping, including documents still waiting for it to be confirmed, and tells the search apart', async () => {
    const waiting = await doc('Waiting panel', 'Thyroid panel');
    await getStore().sourceFiles.setGroupingConfirmed(OWNER_ID, waiting.sourceFileId, false);
    model = new ScriptedModel([{ say: 'ok' }]);
    resetChatLlm(llmWith(model));
    await ask({ question: 'is this grouped right?', screen: { page: 'upload_pages', uploadId: waiting.sourceFileId } });
    const sent = model.seen[0].map(m => String(m.content)).join('\n');
    expect(sent).toContain('grouping NOT yet confirmed');
    expect(sent).toContain('Waiting panel');
  });

  it('resolves the selected field or result, and ignores an id that is not this document’s', async () => {
    const d = await doc('Blood count', 'Complete blood count');
    await result(d.id, d.pageId, 'hemoglobin', '13.5', '2026-01-10');
    const [m] = await getStore().measurements.listForDocument(OWNER_ID, d.id);
    model = new ScriptedModel([{ say: 'a' }, { say: 'b' }]);
    resetChatLlm(llmWith(model));
    await ask({ question: 'why is this flagged?', screen: { page: 'document', documentId: d.id, selectedId: m.id } });
    expect(model.seen[0].map(x => String(x.content)).join('\n')).toContain('selected result Hemoglobina: 13.5 g/dL');
    await ask({ question: 'and this?', screen: { page: 'document', documentId: d.id, selectedId: 'not-an-id-of-mine' } });
    expect(model.seen[1].map(x => String(x.content)).join('\n')).not.toContain('selected');
  });

  it('is also given to the fixed pipeline, which cites a section the same way', async () => {
    const d = await doc('Blood count', 'Complete blood count');
    await result(d.id, d.pageId, 'hemoglobin', '13.5', '2026-01-10');
    const seen: Array<{ label: string; text: string }[]> = [];
    resetChatLlm({
      agentModel: () => null,
      answerQuestion: async (_q: string, records: Array<{ label: string; text: string }>) => { seen.push(records); return { answer: 'It was 13.5 [D1.results].', sources: ['D1.results'] }; },
    } as unknown as ChatLlm);
    const res = await ask({ question: 'what is this value?', screen: { page: 'document', documentId: d.id } });
    expect(seen[0].map(r => r.label)).toEqual(expect.arrayContaining(['S0', 'D1.summary', 'D1.results']));
    expect(res.json().sources).toMatchObject([{ label: 'D1.results', section: 'results', id: d.id }]);
  });
});

describe('the limits of the loop', () => {
  it('stops after the allowed rounds and makes the model answer without tools', async () => {
    await doc('Blood count', 'Complete blood count');
    // The model never stops asking. After the rounds are used the pending request is replaced by an instruction, and the next reply is the answer.
    let calls = 0;
    const loop = new (class extends ScriptedModel {
      async _generate(messages: BaseMessage[]): Promise<ChatResult> {
        calls++;
        const last = messages.at(-1);
        if (last && String(last.content).startsWith('Tools are no longer available')) {
          return { generations: [{ text: 'Answering with what I have.', message: new AIMessage('Answering with what I have.') }] };
        }
        return super._generate(messages);
      }
    })([{ tools: [{ name: 'search_documents', args: { query: 'blood' } }] }]);
    resetChatLlm(llmWith(loop));
    const res = await ask({ question: 'blood' });
    expect(res.statusCode).toBe(200);
    expect(res.json().answer).toBe('Answering with what I have.');
    // Eight rounds of tools, then the instruction, then the answer.
    expect(calls).toBeLessThanOrEqual(11);
  });

  it('cuts what a tool returns and stops reading when the budget for the question is used', async () => {
    for (let i = 0; i < 4; i++) {
      const d = await doc(`Panel ${i}`, 'Long panel', OWNER_ID, `2026-02-0${i + 1}`);
      for (let n = 0; n < 40; n++) await result(d.id, d.pageId, `test${n}`, '1', `2026-02-0${i + 1}`);
    }
    model = new ScriptedModel([
      { tools: [{ name: 'search_documents', args: { query: 'panel' } }] },
      { tools: [1, 2, 3, 4].map(n => ({ name: 'get_document', args: { label: `D${n}`, sections: ['results'] } })) },
      { say: 'ok' },
    ]);
    resetChatLlm(llmWith(model));
    await ask({ question: 'panel' });
    const out = toolOutputs(model);
    expect(out.every(o => o.length <= 12_200)).toBe(true);
  });
});

describe('fallbacks and switches', () => {
  it('answers without tools when the model cannot take them and when the agent fails', async () => {
    await doc('Blood count', 'Complete blood count');
    resetChatLlm(llmWith(null));
    expect((await ask({ question: 'blood count' })).json().answer).toBe('from the fixed pipeline');

    const broken = new (class extends ScriptedModel { async _generate(): Promise<ChatResult> { throw new Error('provider down'); } })([]);
    resetChatLlm(llmWith(broken));
    const reply = (await ask({ question: 'blood count' })).json();
    expect(reply.answer).toBe('from the fixed pipeline');
    // Said, so the page can tell the person no change could be prepared.
    expect(reply.limited).toBe(true);
  });

  it('asks once more where the connection was lost, and keeps a change prepared before the model stopped answering', async () => {
    await doc('Blood count', 'Complete blood count');
    let lost = 1;
    const dropped = new (class extends ScriptedModel { async _generate(m: BaseMessage[]): Promise<ChatResult> { if (lost-- > 0) throw new ModelUnreachableError(new TypeError('Load failed')); return super._generate(m); } })([{ say: 'answered' }]);
    resetChatLlm(llmWith(dropped));
    const again = (await ask({ question: 'blood count' })).json();
    expect(again).toMatchObject({ answer: 'answered' });
    expect(again.limited).toBeUndefined();

    const stopped = new (class extends ScriptedModel { async _generate(m: BaseMessage[]): Promise<ChatResult> { if (this.seen.length === 2) throw new Error('The operation was aborted due to timeout'); return super._generate(m); } })([
      { tools: [{ name: 'search_documents', args: { query: 'blood' } }] },
      { tools: [{ name: 'propose_note', args: { document: 'D1', text: 'Ask about iron.' } }] },
    ]);
    resetChatLlm(llmWith(stopped));
    const kept = (await ask({ question: 'add a note to the blood count: ask about iron' })).json();
    expect(kept.proposals).toHaveLength(1);
    expect(kept.answer).toContain('cut off before I finished');
    expect(kept.limited).toBeUndefined();
  });

  it('answers on an empty archive with no model asked, so no question is spent on being told there is nothing (the panel offers the help topics)', async () => {
    model = new ScriptedModel([{ say: 'should not be asked' }]);
    resetChatLlm(llmWith(model));
    expect((await ask({ question: 'how do I start?' })).json()).toMatchObject({ answer: null, sources: [], empty: true });
    expect(model.seen).toHaveLength(0);
  });

  it('answers a question about the records on an empty archive with the note that there is nothing yet, never with the plans (T-180)', async () => {
    const helper = new ScriptedModel([{ say: NEEDS_PLAN }]);
    resetChatLlm({ ...llmWith(null), helpModel: () => helper } as unknown as ChatLlm);
    const reply = (await ask({ question: 'what did my last blood test say?' })).json();
    expect(helper.seen.length).toBeGreaterThan(0);
    expect(reply).toMatchObject({ answer: null, empty: true });
    expect(reply.plans).toBeUndefined();
    // A question about Spine itself is still answered by the help.
    resetChatLlm({ ...llmWith(null), helpModel: () => new ScriptedModel([{ say: 'Press Add documents at the top.' }]) } as unknown as ChatLlm);
    expect((await ask({ question: 'how do I add a file?' })).json().answer).toBe('Press Add documents at the top.');
  });
});

describe('what is held to, in code', () => {
  it('has no tool that changes anything: an action tool only proposes (chat-actions.test.ts runs them)', () => {
    for (const [name, kind] of Object.entries(TOOL_KINDS)) expect(name.startsWith('propose_')).toBe(kind === 'action');
  });

  it('cites the document where the model made up a part of it', () => {
    expect(toKnownSections('Fever [D9.read_page_53], values [D2.results].')).toBe('Fever [D9], values [D2.results].');
  });

  it('names a document by its title where the model wrote its working label as a name, and leaves citations as they are (T-67)', () => {
    const nameOf = (label: string) => ({ D1: 'Blood count, 2025-03-12', D3: 'Ultrasound, 2025-06-01', D41: 'Discharge letter, 2026-04-06' } as Record<string, string>)[label] ?? null;
    expect(withoutBareLabels('D1: anaemia. D41: discharged home. See [D1.results] and [D41].', nameOf)).toBe('Blood count, 2025-03-12: anaemia. Discharge letter, 2026-04-06: discharged home. See [D1.results] and [D41].');
    // A label it was not given, a word with digits and a dose stay as written.
    expect(withoutBareLabels('D99: unknown; vitamin D3 and 2D echo stay.', nameOf)).toBe('D99: unknown; vitamin D3 and 2D echo stay.');
    expect(withoutBareLabels('The documents:\n- D3 shows a cyst\nD41 says discharged.', nameOf)).toBe('The documents:\n- Ultrasound, 2025-06-01 shows a cyst\nDischarge letter, 2026-04-06 says discharged.');
  });

  it('turns grouped citations into one marker each', () => {
    expect(splitCitations('A [D1, d2.Results] and [see D3] and [D4].')).toBe('A [D1][D2.results] and [see D3] and [D4].');
    expect(splitCitations('fever for three days [D1], [page 13]. Discharged [pagina 53–55].')).toBe('fever for three days [D1], (page 13). Discharged (pagina 53–55).');
  });

  it('checks what the screen says', () => {
    expect(checkScreen({ page: 'document', documentId: 'abc', editing: true })).toEqual({ page: 'document', documentId: 'abc', editing: true });
    expect(checkScreen({ page: 'nowhere' })).toMatch(/page/);
    expect(checkScreen({ page: 'timeline', documentIds: Array.from({ length: 31 }, (_, i) => `d${i}`) })).toMatch(/at most 30/);
    expect(checkScreen({ page: 'timeline', filters: { a: 1 } })).toMatch(/filters/);
    expect(checkScreen({ page: 'document', documentId: 'x'.repeat(65) })).toMatch(/id/);
  });

  it('rejects a bad screen with a 400', async () => {
    expect((await ask({ question: 'x', screen: { page: 'nowhere' } })).statusCode).toBe(400);
  });
});

describe('searching by what the store knows, before anything is ranked', () => {
  const search = async (args: Record<string, unknown>) => {
    model = new ScriptedModel([{ tools: [{ name: 'search_documents', args }] }, { say: 'ok' }]);
    resetChatLlm(llmWith(model));
    expect((await ask({ question: 'find it' })).statusCode).toBe(200);
    return toolOutputs(model).join('\n');
  };

  it('lists by dates alone, with no keywords, and nothing outside them', async () => {
    await doc('Autumn visit', 'a visit', OWNER_ID, '2025-10-14', 'consultation_note');
    await doc('Spring visit', 'a visit', OWNER_ID, '2026-03-02', 'consultation_note');
    const out = await search({ date_from: '2025-10-01', date_to: '2025-10-31' });
    expect(out).toMatch(/Autumn visit/);
    expect(out).not.toMatch(/Spring visit/);
    expect(await search({})).toMatch(/Give keywords, or narrow/);
  });

  it('applies dates before ranking, so an old match is not lost behind many newer ones', async () => {
    for (let i = 0; i < 30; i++) await doc(`Cardiology note ${i}`, 'cardiology', OWNER_ID, '2026-02-01', 'consultation_note');
    await doc('Old cardiology letter', 'cardiology', OWNER_ID, '2024-05-05', 'consultation_note');
    const out = await search({ query: 'cardiology', date_from: '2024-01-01', date_to: '2024-12-31' });
    expect(out).toMatch(/Old cardiology letter/);
    expect(out).not.toMatch(/Cardiology note/);
  });

  it('narrows by type, tag and provider, as the timeline does', async () => {
    const a = await seedDocument({ docType: 'lab_result', docDate: '2026-01-05', provider: 'Laborator Exemplu', aiSummary: 'lipids', tags: ['lab'] });
    await getStore().documents.update(OWNER_ID, a.id, { title: 'Lipids' });
    const b = await seedDocument({ docType: 'consultation_note', docDate: '2026-01-06', provider: 'Clinica Exemplu', aiSummary: 'visit', tags: ['cardiology'] });
    await getStore().documents.update(OWNER_ID, b.id, { title: 'Visit' });
    expect(await search({ tag: 'Cardiology' })).toMatch(/Visit/);
    expect(await search({ tag: 'cardiology' })).not.toMatch(/Lipids/);
    expect(await search({ provider: 'laborator' })).toMatch(/Lipids/);
    expect(await search({ doc_type: 'lab_result' })).not.toMatch(/Visit/);
  });

  it('gives each document its confirmed links with labels to use, and nothing the owner has not confirmed or cannot see', async () => {
    const visit = await doc('Follow-up visit', 'cardiology follow-up', OWNER_ID, '2026-03-02', 'consultation_note');
    const tests = await doc('Blood tests', 'lipids', OWNER_ID, '2026-03-12');
    const earlier = await doc('First visit', 'cardiology', OWNER_ID, '2025-10-14', 'consultation_note');
    const guessed = await doc('Unrelated scan', 'imaging', OWNER_ID, '2026-03-20');
    const hidden = await doc('Set aside note', 'cardiology', OWNER_ID, '2026-03-05', 'consultation_note');
    await getStore().pages.setHiddenForDocument(OWNER_ID, hidden.id, true);
    const at = '2026-03-13T00:00:00Z';
    await getStore().links.add(OWNER_ID, { from_document_id: visit.id, to_document_id: tests.id, kind: 'requests', source: 'owner', state: 'confirmed', reason: null }, at);
    await getStore().links.add(OWNER_ID, { from_document_id: earlier.id, to_document_id: visit.id, kind: 'follow_up', source: 'owner', state: 'confirmed', reason: null }, at);
    await getStore().links.add(OWNER_ID, { from_document_id: visit.id, to_document_id: guessed.id, kind: 'requests', source: 'auto', state: 'proposed', reason: null }, at);
    await getStore().links.add(OWNER_ID, { from_document_id: visit.id, to_document_id: hidden.id, kind: 'requests', source: 'owner', state: 'confirmed', reason: null }, at);

    model = new ScriptedModel([
      { tools: [{ name: 'search_documents', args: { query: 'follow-up' } }] },
      // The labels the links gave are usable at once, without searching for the documents themselves.
      { tools: [{ name: 'propose_share_link', args: { documents: ['D1', 'D2', 'D3'] } }] },
      { say: 'Proposed.' },
    ]);
    resetChatLlm(llmWith(model));
    const res = await ask({ question: 'share the follow-up and what goes with it' });
    const out = toolOutputs(model)[0];
    expect(out).toMatch(/D1: Follow-up visit[^\n]*Linked: [^\n]*asked for D\d \(Blood tests/);
    expect(out).toMatch(/follows up D\d \(First visit/);
    expect(out).not.toMatch(/Unrelated scan|Set aside note/);
    const shared = res.json().proposals[0].documents.map((d: { id: string }) => d.id).sort();
    expect(shared).toEqual([visit.id, tests.id, earlier.id].sort());
  });
});

describe('the budget the model is told', () => {
  it('says how many rounds of tools it has, that calls made together are one round, and what day it is', async () => {
    await seedDocument({ docType: 'lab_result', docDate: '2026-01-05', aiSummary: 'lipids' }); // an empty archive is answered without the model
    model = new ScriptedModel([{ say: 'ok' }]);
    resetChatLlm(llmWith(model));
    await ask({ question: 'hello' });
    const system = String(model.seen[0][0].content);
    expect(system).toMatch(/at most 8 rounds of tool calls/);
    expect(system).toMatch(/together in one turn are one round/);
    // Without the date, "a year ago" is a guess, and a wrong guess of the period sends it searching.
    expect(system).toContain(`Today is ${new Date().toISOString().slice(0, 10)}.`);
  });
});

describe('a chain of connected documents reaches only documents that are shown', () => {
  it('does not step onto a set-aside document, past it, or onto one of an upload whose grouping is not confirmed', async () => {
    const a = await doc('Start visit', 'cardiology start', OWNER_ID, '2026-01-01', 'consultation_note');
    const b = await doc('Set aside middle', 'middle', OWNER_ID, '2026-01-10');
    const c = await doc('Beyond the middle', 'beyond', OWNER_ID, '2026-01-20');
    const u = await doc('Unconfirmed upload doc', 'unconfirmed', OWNER_ID, '2026-01-15');
    const shownOne = await doc('Shown neighbour', 'neighbour', OWNER_ID, '2026-01-05');
    await getStore().pages.setHiddenForDocument(OWNER_ID, b.id, true);
    await getStore().sourceFiles.setGroupingConfirmed(OWNER_ID, u.sourceFileId, false);
    const at = '2026-02-01T00:00:00Z';
    const link = (from: string, to: string) => getStore().links.add(OWNER_ID, { from_document_id: from, to_document_id: to, kind: 'requests', source: 'owner', state: 'confirmed', reason: null }, at);
    await link(a.id, b.id); await link(b.id, c.id); await link(a.id, u.id); await link(a.id, shownOne.id);

    // The document page's chain.
    const res = await app.inject({ method: 'GET', url: `/api/documents/${a.id}/chain`, headers: { cookie } });
    expect(res.statusCode).toBe(200);
    const ids = (res.json() as { nodes: Array<{ id: string }> }).nodes.map(n => n.id).sort();
    expect(ids).toEqual([a.id, shownOne.id].sort());

    // The assistant's tool.
    model = new ScriptedModel([
      { tools: [{ name: 'search_documents', args: { query: 'cardiology start' } }] },
      { tools: [{ name: 'get_connected_documents', args: { label: 'D1' } }] },
      { say: 'ok' },
    ]);
    resetChatLlm(llmWith(model));
    expect((await ask({ question: 'what is connected to the start visit?' })).statusCode).toBe(200);
    const out = toolOutputs(model).join('\n');
    expect(out).toMatch(/Shown neighbour/);
    expect(out).not.toMatch(/Set aside middle|Beyond the middle|Unconfirmed upload doc/);
  });
  it('is told the language the person reads in, so an answer follows it and not the records', async () => {
    const systemOf = (m: ScriptedModel) => String(m.seen[0]![0]!.content);
    await seedDocument({ docType: 'lab_result', docDate: '2026-01-05', aiSummary: 'lipids' }); // an empty archive is answered without the model
    model = new ScriptedModel([{ say: 'ok' }]);
    resetChatLlm(llmWith(model));
    expect((await ask({ question: 'Explain this document in plain words', language: 'en' })).statusCode).toBe(200);
    expect(systemOf(model)).toMatch(/Write in English, the language the person reads the app in, whatever language the records are in/);
    expect(systemOf(model)).toMatch(/never as 2026-03-09/);
    // Another of the languages the app has, and a language it has not (the question's own language applies then).
    model = new ScriptedModel([{ say: 'ok' }]);
    resetChatLlm(llmWith(model));
    await ask({ question: 'Explică documentul', language: 'ro' });
    expect(systemOf(model)).toMatch(/Write in Romanian/);
    model = new ScriptedModel([{ say: 'ok' }]);
    resetChatLlm(llmWith(model));
    await ask({ question: 'What is this?', language: 'klingon' });
    expect(systemOf(model)).toMatch(/Write in the language of the question/);
    expect(systemOf(model)).not.toMatch(/Write in (English|Romanian|German)/);
  });
});
