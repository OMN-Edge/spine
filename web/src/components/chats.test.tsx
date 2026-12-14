import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { OtherMessage, UserBubble, WriteBox } from '@omn-edge/chat-kit';
import { I18nProvider } from '../i18n';
import { SpineChat } from './spine-chat';

const source = (file: string) => readFileSync(join(__dirname, file), 'utf8');

/** Every chat of Spine's is drawn in chat-kit's one frame (the review of 2026-12-06 found the support desk's assistant drawn apart, and sending on Enter on a phone). */
describe('the chats’ frame', () => {
  it('draws a conversation between people from the same parts: the other side’s card and the field (a doctor’s was written apart, the review of 2026-12-11)', () => {
    for (const file of ['support/SupportViews.tsx', 'practice/Thread.tsx']) {
      expect(source(file), file).toContain('<OtherMessage ');
      expect(source(file), file).toContain('<WriteBox');
      expect(source(file), file).not.toContain('<textarea value={text}');
      expect(source(file), file).not.toMatch(/<VertebraMark \/>\{(connection\.otherName|m\.name|name) /);
    }
    // In Spine's settings: the vertebra beside the name, and the chat's words in the person's language.
    const spine = (node: ReactNode) => renderToStaticMarkup(<I18nProvider><SpineChat>{node}</SpineChat></I18nProvider>);
    const card = spine(<OtherMessage name="Dr. Ana Exemplu" dashed>Hello</OtherMessage>);
    expect(card).toMatch(/<svg[^>]*>.*<\/svg>Dr\. Ana Exemplu/);
    expect(card).toContain('ck-other-asks');
    const box = spine(<WriteBox value="" onChange={() => undefined} onSend={() => undefined} disabled label="Message" placeholder="Write…" />);
    expect(box).toMatch(/<button type="submit" disabled=""[^>]*aria-label="Send"/);
  });

  it('draws what was asked one way in every chat, a long word broken rather than out of the bubble (the desk’s did not break it)', () => {
    expect(renderToStaticMarkup(<UserBubble>Why?</UserBubble>)).toContain('ck-user');
    for (const file of ['ChatPanel.tsx', 'SharedChat.tsx', 'ChatWelcome.tsx', 'support/SupportViews.tsx', 'operator/Desk.tsx', 'practice/Thread.tsx']) {
      expect(source(file), file).toContain('<UserBubble>');
      expect(source(file), file).not.toContain('rounded-br-md bg-brand-50 px-3');
    }
  });

  it('sends on Enter by the one rule (chat-kit’s sendsOn), the desk’s assistant too', () => {
    // The desk's box asks the same rule, and no longer has an Enter of its own.
    expect(source('operator/Desk.tsx')).toContain('sendsOn(e)');
    expect(source('operator/Desk.tsx')).not.toMatch(/e\.key === 'Enter'/);
  });
});
