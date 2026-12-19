import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

const read = vi.hoisted(() => ({ state: { practice: undefined as unknown, failed: true } }));
vi.mock('../practice', async importOriginal => ({ ...(await importOriginal<typeof import('../practice')>()), usePractice: () => ({ ...read.state, refresh: async () => undefined }) }));

import Practice from './Practice';

Object.assign(globalThis, { window: { location: { search: '', origin: 'https://spine.example' } } });
const page = (path: string) => renderToStaticMarkup(<MemoryRouter initialEntries={[path]}><Practice /></MemoryRouter>);

/** A doctor's own practice that could not be read is not "no practice": the form that opens one would write over the profile when saved. */
describe('a practice that could not be read', () => {
  it('says so and offers to ask again, on every page of the practice, never the form that opens one', () => {
    for (const path of ['/', '/register', '/profile', '/sign']) {
      const html = page(path);
      expect(html).toContain('Your practice could not be loaded. Check your connection.');
      expect(html).toContain('Try again');
      expect(html).not.toContain('Open a practice on Spine');
    }
  });

  it('says so too when a read after a change fails, not the form of the "no practice" read before it', () => {
    read.state = { practice: null, failed: true };
    for (const path of ['/', '/register', '/profile', '/sign']) {
      const html = page(path);
      expect(html).toContain('Your practice could not be loaded. Check your connection.');
      expect(html).not.toContain('Open a practice on Spine');
    }
    read.state = { practice: undefined, failed: true };
  });

  it('still shows the form to a doctor who has no practice yet', () => {
    read.state = { practice: null, failed: false };
    expect(page('/')).toContain('Open a practice on Spine');
    read.state = { practice: undefined, failed: true };
  });

  it('opens records the same way from the patients’ list and a conversation, saying when the key changed or the link does not open', () => {
    const source = readFileSync(new URL('./Practice.tsx', import.meta.url), 'utf8');
    expect(source.match(/openAddressedLink\(/g)).toHaveLength(1);
    expect(source.match(/= useOpenRecords\(\)/g)).toHaveLength(2);
    expect(source.match(/\{\(failure \|\| endFailed\) && <p role="alert"/g)).toHaveLength(1);
    expect(source).toContain('{(error || failure) && <p role="alert"');
  });
});
