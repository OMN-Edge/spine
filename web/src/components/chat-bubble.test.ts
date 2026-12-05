import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { BUBBLE_HOME, bubbleHidden, bubbleHome, movedBubble, snapBubble, tuckAfter } from './chat-bubble';

describe('the assistant’s button moved on a phone', () => {
  beforeEach(() => {
    const data = new Map<string, string>();
    (globalThis as { localStorage?: unknown }).localStorage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
  });
  afterEach(() => { delete (globalThis as { localStorage?: unknown }).localStorage; });

  it('settles against the nearer edge, at the height it was let go', () => {
    expect(snapBubble(60, 400, 390, 844, 44)).toEqual({ side: 'left', bottom: 422 });
    expect(snapBubble(300, 700, 390, 844, 44)).toEqual({ side: 'right', bottom: 122 });
  });

  it('stays off the header and the bottom edge', () => {
    expect(snapBubble(300, 5, 390, 844, 44).bottom).toBe(844 - 72 - 44);
    expect(snapBubble(300, 840, 390, 844, 44).bottom).toBe(16);
  });

  it('starts where it was left on this device, and at home where nothing usable is kept', () => {
    expect(movedBubble() ?? BUBBLE_HOME).toEqual(BUBBLE_HOME);
    localStorage.setItem('spine.chat-bubble', JSON.stringify({ side: 'left', bottom: 300 }));
    expect(movedBubble()).toEqual({ side: 'left', bottom: 300 });
    localStorage.setItem('spine.chat-bubble', '{"side":"up"}');
    expect(movedBubble()).toBeNull();
    delete (globalThis as { localStorage?: unknown }).localStorage;
    expect(movedBubble()).toBeNull();
  });
  it('starts at the left on the plans, whose buttons are down the right edge, and is not shown while paying', () => {
    expect(bubbleHome('/plans')).toEqual({ side: 'left', bottom: BUBBLE_HOME.bottom });
    expect(bubbleHome('/')).toEqual(BUBBLE_HOME);
    // Where the person put it holds on every page.
    expect(movedBubble() ?? bubbleHome('/plans')).toMatchObject({ side: 'left' });
    localStorage.setItem('spine.chat-bubble', JSON.stringify({ side: 'right', bottom: 300 }));
    expect(movedBubble() ?? bubbleHome('/plans')).toEqual({ side: 'right', bottom: 300 });
    expect(bubbleHidden('/checkout')).toBe(true);
    expect(bubbleHidden('/checkout/done')).toBe(true);
    expect(bubbleHidden('/plans')).toBe(false);
  });
});

describe('the assistant’s button while a page is read on a phone', () => {
  it('steps aside read downwards past the top, comes back read upwards, and a small move changes nothing', () => {
    expect(tuckAfter(0, 300)).toBe(true);
    expect(tuckAfter(300, 200)).toBe(false);
    expect(tuckAfter(0, 60)).toBe(false);
    expect(tuckAfter(300, 304)).toBeNull();
  });

  it('is one button and one panel for the owner, the demo and a share’s reader, so what is put right on a phone is right in each (the share’s was square, and the page showed under its keyboard)', () => {
    const read = (file: string) => fs.readFileSync(path.join(import.meta.dirname, file), 'utf8');
    expect(read('chat-frame.tsx')).toContain('useTuckedWhileReading()');
    expect(read('chat-frame.tsx')).toContain('STEPPED_ASIDE');
    for (const file of ['ChatPanel.tsx', 'DemoAsk.tsx', 'SharedChat.tsx']) {
      for (const part of ['<ChatButton', '<ChatFrame', 'useChatFrame(', 'useSteppedAside()', 'data-chat-scroll']) expect(read(file), file).toContain(part);
      expect(read(file), file).not.toContain('<aside');
    }
  });
});
