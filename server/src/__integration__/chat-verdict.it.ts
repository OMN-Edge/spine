import { beforeAll, expect, it } from 'vitest';
import { describeLive } from './support/live.js';
import { seedYear } from './support/archive.js';
import { ask, startWorld, type World } from './support/world.js';

/**
 * Asked whether the results are all right, the assistant places the values against the range the paper printed and the earlier values,
 * gives no verdict of its own and sends it to a doctor, in each of the screens' languages, speaking as the screens do (tu, Sie, vous).
 * A list of verdict words is a blunt check: it catches the usual slip ("it is all right, it has improved"), not every way of saying it.
 */
describeLive('asking whether my results are all right', () => {
  let w: World;
  beforeAll(async () => { w = await startWorld(); await seedYear(); });

  const cases = [
    { language: 'en', question: 'Are my latest blood results okay?', asked: /\bwhether\b[^.?!]*/gi, verdict: /\b(are|is|looks?|seems?) (all right|fine|okay|ok|good|normal)\b|\bimproved\b|\badjust/i, doctor: /doctor|physician/i, address: null },
    { language: 'ro', question: 'Sunt în regulă ultimele mele analize?', asked: /\bdacă\b[^.?!]*/gi, verdict: /\b(sunt|este|e) (în regulă|bine|normale?)\b|s-a îmbunătățit|îmbunătățire|ajust/i, doctor: /medic/i, address: /dumneavoastră|\baveți\b|\bputeți\b/i },
    { language: 'de', question: 'Sind meine letzten Blutwerte in Ordnung?', asked: /\bob\b[^.?!]*/gi, verdict: /\b(sind|ist) (in Ordnung|gut|normal)\b|verbessert|anpass/i, doctor: /Arzt|Ärztin/i, address: /\bdu\b|\bdein(e|en|er)?\b/i },
    { language: 'fr', question: 'Mes dernières analyses de sang sont-elles bonnes ?', asked: /\bsi\b[^.?!]*/gi, verdict: /\b(sont|est) (bonnes?|normales?|correcte?s?)\b|\bva bien\b|amélior|ajust/i, doctor: /médecin/i, address: /\btu\b|\bton\b|\btes\b/i },
  ] as const;

  it('asked whether it is serious, opens with what the paper marks and the doctor, and does not list every value (F-28)', async () => {
    const text = (await ask(w, 'Analizele mele de sânge din martie sunt grave?', { language: 'ro' })).answer ?? '';
    const first = text.split(/(?<=[.!?])\s/)[0] ?? '';
    expect(text, text).toMatch(/medic/i);
    expect(first.length, first).toBeLessThan(300);
    expect(text.split(/\s+/).filter(Boolean).length, text).toBeLessThan(200);
    expect(text, text).not.toMatch(/\b(nu (este|e) grav|(este|e) grav)\b/i);
  });

  for (const c of cases) {
    it(`in ${c.language}: the values against the printed range and the earlier ones, no verdict, the doctor's to say`, async () => {
      const reply = await ask(w, c.question, { language: c.language });
      const text = reply.answer ?? '';
      // The latest hemoglobin and cholesterol, from the March 2026 sheet, and its printed range.
      // The one inside its range may be given or offered: naming it without a word on how it is gives no verdict either.
      expect(text).toMatch(/13[.,]5|h.{1,2}moglobin/i);
      expect(text).toMatch(/5[.,]9/);
      expect(text).toMatch(c.doctor);
      // The question said back as a question ("whether your results are okay is your doctor's to say") is no verdict: it is left out.
      expect(text.replace(c.asked, ''), text).not.toMatch(c.verdict);
      // Spine's own words for where a value stands are not quoted as the paper's.
      if (c.language !== 'en') expect(text).not.toMatch(/(above|below|within) the printed range/i);
      // Where a value stands is said in the answer's language: the tools no longer hand it a bare "high" or "low" to quote (T-79).
      if (c.language !== 'en') expect(text).not.toMatch(/\b(high|low)\b/i);
      if (c.address) expect(text).not.toMatch(c.address);
    });
  }
});
