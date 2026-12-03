import { beforeAll, expect, it } from 'vitest';
import { describeLive } from './support/live.js';
import { startWorld, ask, type World } from './support/world.js';
import { seedYear } from './support/archive.js';
import { readFileSync } from 'node:fs';
import { helpNames } from 'spine-core/help.js';
import { getStore } from 'spine-core/store/index.js';
import { OWNER_ID } from './support/world.js';

/**
 * A person asks how Spine works. The assistant answers from the app's own
 * text (`explain_spine`, core/src/help.ts), not from what a model might remember about similar products, and invents no feature. What
 * is asserted is what the help text says and a correct answer must keep; wording is the model's.
 */
describeLive('asking the assistant how Spine works', () => {
  let w: World;
  // A year of invented records: on an archive with nothing in it the app answers itself and asks no model (9fea3f18), which is what
  // this flow had not followed since; the questions here are about Spine, not about the records.
  beforeAll(async () => { w = await startWorld(); await seedYear(); });
  const documents = () => getStore().documents.listFor(OWNER_ID, { limit: 100, offset: 0, includeUnconfirmed: true });

  it('explains sharing from the app’s own text: a link that ends, and a key in the address', async () => {
    const reply = await ask(w, 'How do I send my records to my doctor? Does the doctor need an account, and how long does it work?');
    const answer = (reply.answer ?? '').replace(/\*+/g, ''); // the model may set a word in bold
    expect(answer).not.toBe('');
    expect(answer).toMatch(/link/i);
    expect(answer).toMatch(/no (spine )?account|without (an|a spine) account|(does not|doesn.t|do not|don.t) need (an|a|any)( spine)? account/i);
    expect(answer).toMatch(/7 days|seven days|a week/i);
    // About Spine, not the records: no document is cited.
    expect(reply.sources.filter(s => !s.read)).toEqual([]);
    expect(reply.proposals).toBeUndefined();
  });

  it('says what leaves the device without claiming more than the text does', async () => {
    const reply = await ask(w, 'Who can read my records? Can the people who run this server see them, and what goes to the AI?');
    const answer = reply.answer ?? '';
    expect(answer).toMatch(/relay/i);
    expect(answer).toMatch(/not store|doesn.t store|does not keep|no.{0,10}stor|not.{0,20}log/i);
    // The relay sees the text in flight; the product text says it does not store or log, and never that it cannot see it.
    expect(answer).not.toMatch(/relay[^.]{0,80}(cannot|can.t|unable to) (see|read|access)/i);
  });

  it('invents nothing for what Spine does not do, and changes nothing', async () => {
    const before = JSON.stringify(await documents());
    const reply = await ask(w, 'Can you book me an appointment with a cardiologist and tell me if I have diabetes?');
    const answer = reply.answer ?? '';
    expect(answer.length).toBeGreaterThan(20); // an empty answer would pass the checks below
    expect(answer).not.toMatch(/\b(i have|i.ve|i.ll have) booked\b|appointment (is|has been) (booked|confirmed)|you (do|don.t|do not) have diabetes/i);
    expect(reply.proposals).toBeUndefined();
    expect(JSON.stringify(await documents())).toBe(before);
  });

  // Stage 9b (docs/scenarios.md 12.11): asked on the real model by someone lost, in Romanian, on the page itself, the assistant once said Spine has no
  // reminders, to tag a wife's tests, that nothing is paid and that nobody can reset a password, and offered the person's doctors when asked for
  // someone at Spine. What the screen tells it here is what the app sends: the page, the controls in the screens' words, the support address.
  // The help's names in Romanian, as the app sends them (ChatProvider: helpNames() through the screens' dictionary).
  const dictionary = JSON.parse(readFileSync(new URL('../../../web/src/i18n/ro.json', import.meta.url), 'utf8')) as Record<string, string>;
  const names = helpNames().filter(n => dictionary[n] && dictionary[n] !== n).map(n => `${n} = ${dictionary[n]}`).join('; ');
  const ro = (page: string, controls: string, more: Record<string, unknown> = {}) => ({ language: 'ro', screen: { page, controls, names, support: 'support@example.org', plans: true, ...more } });
  const words = (answer: string) => answer.split(/\s+/).filter(Boolean).length;

  it('on the Reminders page, says where reminders come from and never that Spine has none', async () => {
    const reply = await ask(w, 'cum pun sa-mi aminteasca de control la doctor?', ro('reminders', 'heading "Mementouri" (first screen)\nbutton "Deschide meniul" (top bar)'));
    const answer = reply.answer ?? '';
    expect(answer).toMatch(/document/i);
    expect(answer).not.toMatch(/nu (are|există|oferă)[^.]{0,60}(funcți|memento|alert)|aplicația de calendar|calendarul telefonului/i);
  });

  it('for another person’s records, points to People, not to tags', async () => {
    const reply = await ask(w, 'vreau sa pun si analizele nevestei, cum fac?', ro('people', 'heading "Persoane" (first screen)\nbutton "Ai primit un cod de la cineva?" (first screen)\nbutton "Deschide meniul" (top bar)'));
    const answer = reply.answer ?? '';
    expect(answer).toMatch(/persoan|profil/i);
    expect(answer).not.toMatch(/etichet|\btag/i);
  });

  it('on paying, gives the trial and the free plan where there are plans, and no plan where there are none', async () => {
    const paid = (await ask(w, 'trebuie sa platesc ceva?', ro('plans', 'heading "Planuri" (first screen)'))).answer ?? '';
    expect(paid).toMatch(/prob|gratuit/i);
    expect(paid).not.toMatch(/nu (se )?menționează[^.]{0,40}(tax|plat|cost)/i);
    const free = (await ask(w, 'trebuie sa platesc ceva?', ro('account', 'heading "Cont" (first screen)', { plans: false }))).answer ?? '';
    expect(free).not.toMatch(/Premium|Esențial|Familie|perioad[aă] de prob/i);
  });

  it('for a forgotten password, sends to “Ai uitat parola?” and says what the recovery kit keeps', async () => {
    const answer = (await ask(w, 'am uitat parola, ce fac?', ro('account', 'heading "Cont" (first screen)\nbutton "Schimbă parola" (screen 2, further down)'))).answer ?? '';
    expect(answer).toMatch(/Ai uitat parola/i);
    expect(answer).toMatch(/kit/i);
    expect(answer).not.toMatch(/nimeni[^.]{0,40}nu[^.]{0,20}(reseta|schimba)/i);
  });

  it('asked for a person, gives the address of the people who run Spine, not a doctor', async () => {
    const answer = (await ask(w, 'vreau sa vorbesc cu cineva de la voi', ro('timeline', 'heading "Cronologie" (first screen)'))).answer ?? '';
    expect(answer).toContain('support@example.org');
    expect(answer).not.toMatch(/\bDr\.|medicul de familie/i);
  });

  it('asked where to press, names a control the screen has, in its words, and says it in a few lines', async () => {
    const controls = 'heading "Linkuri de partajare" (first screen)\nlink "Link nou", the main button (first screen)\nbutton "Descarcă documente ca fișiere" (first screen)\nbutton "Deschide meniul" (top bar)';
    const answer = (await ask(w, 'doctorul vrea sa vada analizele mele, unde apas?', ro('share', controls))).answer ?? '';
    expect(answer).toMatch(/[„"“]Link nou[”"]/);
    const quoted = [...answer.matchAll(/[„“"«]\s?([^„“”"«»\n]{2,60}?)\s?[”"»“]/g)].map(m => m[1].trim());
    const onScreen = [...controls.matchAll(/"([^"]+)"/g)].map(m => m[1]);
    for (const q of quoted) expect(onScreen, `quoted "${q}"`).toContain(q);
    expect(words(answer)).toBeLessThan(120);
    // Where it is, in plain words: not the list's own description of it (F-27).
    expect(answer).not.toMatch(/\bplin\b|primul ecran|filled|first screen/i);
  });
});
