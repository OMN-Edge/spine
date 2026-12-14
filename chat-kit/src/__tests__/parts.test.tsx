import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatKit, Markdown, OtherMessage, sendsOn, SendButton, UserBubble, WriteBox } from '../index';

/** The parts as an app draws them: in its words, with its mark, and the defaults where it gives none. */
describe('the chat’s parts', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('speaks English and carries no mark when the app gives nothing', () => {
    expect(renderToStaticMarkup(<SendButton busy={false} disabled onStop={() => undefined} />)).toMatch(/<button type="submit" disabled=""[^>]*aria-label="Ask"/);
    expect(renderToStaticMarkup(<OtherMessage name="Dr. Ana Exemplu">Hello</OtherMessage>)).toContain('<p class="ck-other-name">Dr. Ana Exemplu</p>');
  });

  it('says the app’s words and draws its mark, and what the app leaves out keeps its default', () => {
    const words = (english: string) => ({ Ask: 'Întreabă', Send: 'Trimite', Stop: 'Oprește' })[english] ?? english;
    const html = renderToStaticMarkup(
      <ChatKit words={words} mark={<i className="logo" />}>
        <SendButton busy={false} disabled={false} onStop={() => undefined} />
        <SendButton busy disabled={false} onStop={() => undefined} />
        <WriteBox value="" onChange={() => undefined} onSend={() => undefined} disabled label="Mesaj" placeholder="Scrie…" />
        <OtherMessage name="Dr. Ana Exemplu" dashed>Bună</OtherMessage>
        <ChatKit storageKey="app.bubble"><SendButton busy={false} disabled onStop={() => undefined} /></ChatKit>
      </ChatKit>,
    );
    expect(html).toContain('aria-label="Întreabă"');
    expect(html).toContain('aria-label="Oprește"');
    expect(html).toContain('aria-label="Trimite"');
    expect(html).toContain('<i class="logo"></i>Dr. Ana Exemplu');
    expect(html).toContain('ck-other ck-other-asks');
    // An inner ChatKit that names one setting keeps the outer one's words.
    expect(html.match(/aria-label="Întreabă"/g)).toHaveLength(2);
  });

  it('draws what was asked in its bubble, a long word broken by the style', () => {
    expect(renderToStaticMarkup(<UserBubble>Why?</UserBubble>)).toBe('<p class="ck-user">Why?</p>');
  });

  it('sends on Enter from a keyboard and not from a touch screen, where Enter is a new line', () => {
    const enter = { key: 'Enter', shiftKey: false, nativeEvent: { isComposing: false } };
    vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) });
    expect(sendsOn(enter)).toBe(true);
    vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) });
    expect(sendsOn(enter)).toBe(false);
    expect(sendsOn({ ...enter, shiftKey: true })).toBe(false);
  });

  it('turns an answer’s citations into what the app draws, only in the form the app gives, and never into markup', () => {
    const cite = (label: string) => <a href={`#${label}`}>{label}</a>;
    expect(renderToStaticMarkup(<Markdown text="See **this** [D1] and `x`." cite={cite} citation="D\d+" />)).toBe('<div class="ck-md"><p>See <strong>this</strong> <a href="#D1">D1</a> and <code>x</code>.</p></div>');
    expect(renderToStaticMarkup(<Markdown text="See [D1]." cite={cite} />)).toContain('See [D1].');
    expect(renderToStaticMarkup(<Markdown text={'<img src=x onerror=alert(1)>\n- one\n- two'} />)).toContain('&lt;img src=x onerror=alert(1)&gt;</p><ul><li>one</li><li>two</li></ul>');
  });
});
