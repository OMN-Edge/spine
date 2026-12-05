import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sendsOn, UserBubble } from './chat-frame';

const source = (file: string) => readFileSync(join(__dirname, file), 'utf8');

/** Every chat is drawn in one frame (the review of 2026-12-06 found the support desk's assistant drawn apart, and sending on Enter on a phone). */
describe('the chats’ frame', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('draws what was asked one way in every chat, a long word broken rather than out of the bubble (the desk’s did not break it)', () => {
    expect(renderToStaticMarkup(<UserBubble>Why?</UserBubble>)).toContain('break-words');
    for (const file of ['ChatPanel.tsx', 'SharedChat.tsx', 'ChatWelcome.tsx', 'support/SupportViews.tsx', 'operator/Desk.tsx']) {
      expect(source(file), file).toContain('<UserBubble>');
      expect(source(file), file).not.toContain('rounded-br-md bg-brand-50 px-3');
    }
  });

  it('sends on Enter from a keyboard and not from a touch screen, where Enter is a new line, the desk’s assistant too', () => {
    const enter = { key: 'Enter', shiftKey: false, nativeEvent: { isComposing: false } };
    vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) });
    expect(sendsOn(enter)).toBe(true);
    vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) });
    expect(sendsOn(enter)).toBe(false);
    // The desk's box asks the same rule, and no longer has an Enter of its own.
    expect(source('operator/Desk.tsx')).toContain('sendsOn(e)');
    expect(source('operator/Desk.tsx')).not.toMatch(/e\.key === 'Enter'/);
  });
});
