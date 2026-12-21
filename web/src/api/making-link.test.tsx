import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MAKING_LINK, linksBeingMade, whileMakingLink } from './making-link';
import Working from '../components/Working';

afterEach(() => vi.unstubAllGlobals());

describe('a link being made', () => {
  it('is told when it starts and when it ends, made or failed, so the app shows the spinner meanwhile and not after', async () => {
    const told: number[] = [];
    vi.stubGlobal('window', { dispatchEvent: (e: CustomEvent<number>) => { if (e.type === MAKING_LINK) told.push(e.detail); return true; } });
    let finish!: () => void;
    const making = whileMakingLink(() => new Promise<string>(resolve => { finish = () => resolve('made'); }));
    expect(linksBeingMade()).toBe(1);
    finish();
    expect(await making).toBe('made');
    await expect(whileMakingLink(() => Promise.reject(new Error('offline')))).rejects.toThrow('offline');
    expect(told).toEqual([1, 0, 1, 0]);
    expect(linksBeingMade()).toBe(0);
  });

  it('is said with a spinner and what to keep doing', () => {
    const html = renderToStaticMarkup(<Working text="Preparing the link…" note="Keep this page open, and the screen on, until it is ready." />);
    expect(html).toContain('animate-spin');
    expect(html).toContain('role="status"');
  });
});
