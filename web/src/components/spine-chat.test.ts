import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BUBBLE_HOME } from '@omn-edge/chat-kit';
import { bubbleHidden, bubbleHome } from './spine-chat';

describe('Spine’s settings for the chat’s button on a phone', () => {
  it('starts at the left on the plans, whose buttons are down the right edge, and is not shown while paying', () => {
    expect(bubbleHome('/plans')).toEqual({ side: 'left', bottom: BUBBLE_HOME.bottom });
    expect(bubbleHome('/')).toEqual(BUBBLE_HOME);
    expect(bubbleHidden('/checkout')).toBe(true);
    expect(bubbleHidden('/checkout/done')).toBe(true);
    expect(bubbleHidden('/plans')).toBe(false);
  });

  it('is one button and one panel, chat-kit’s, for the owner, the demo and a share’s reader, so what is put right on a phone is right in each (the share’s was square, and the page showed under its keyboard)', () => {
    const read = (file: string) => fs.readFileSync(path.join(import.meta.dirname, file), 'utf8');
    for (const file of ['ChatPanel.tsx', 'DemoAsk.tsx', 'SharedChat.tsx']) {
      expect(read(file), file).toMatch(/from '@omn-edge\/chat-kit';/);
      for (const part of ['<ChatButton', '<ChatFrame', 'useChatFrame(', 'useSteppedAside()', 'data-chat-scroll']) expect(read(file), file).toContain(part);
      expect(read(file), file).not.toContain('<aside');
    }
    // No copy of the frame is kept in the app.
    expect(fs.existsSync(path.join(import.meta.dirname, 'chat-frame.tsx'))).toBe(false);
    // Spine's settings are given once, at the root, around every chat.
    expect(read('../main.tsx')).toMatch(/<SpineChat>\s*<App \/>\s*<\/SpineChat>/);
  });
});
