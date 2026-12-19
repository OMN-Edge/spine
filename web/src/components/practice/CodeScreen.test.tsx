import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import CodeScreen from './CodeScreen';

/** A doctor on a phone holds the code out: it had no screen of its own, only a small picture under the list and "Print" (the review of 2026-12-11). */
describe('a practice’s code on the whole screen', () => {
  it('shows whose it is and what to do with it, in a dialog over the whole screen that a press anywhere closes', () => {
    const html = renderToStaticMarkup(<CodeScreen name="Dr. Ana Exemplu" practises="Dentist" address="https://spine.example/dr/abc#k=xyz" code="AB12-CD34" onClose={() => undefined} />);
    expect(html).toMatch(/<dialog[^>]*aria-label="Your practice’s code"[^>]*class="[^"]*\bh-full\b[^"]*\bw-full\b/);
    expect(html).toContain('Dr. Ana Exemplu');
    expect(html).toContain('Scan with Spine to connect');
    expect(html).toContain('Key code AB12-CD34');
    expect(readFileSync(new URL('./CodeScreen.tsx', import.meta.url), 'utf8')).toContain('<div onClick={onClose}');
  });

  it('is offered where the code is: on the patients’ page and on the sign, with the address to copy or share', () => {
    const page = readFileSync(new URL('../../pages/Practice.tsx', import.meta.url), 'utf8');
    expect(page.match(/<CodeScreen /g)?.length).toBe(2);
    expect(page).toContain('<InviteLink url={practiceAddress(practice.slug)} />');
    expect(page).not.toContain('navigator.clipboard');
  });
});
