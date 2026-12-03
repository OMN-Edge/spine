import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { GREETING_TOPICS, showsGreeting, WelcomeCard } from './ChatWelcome';
import { HELP_TOPICS } from 'spine-core/help';

Object.assign(globalThis, {
  document: { documentElement: { getAttribute: () => null } },
  window: { matchMedia: () => ({ matches: false }), location: { search: '' } },
});
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/\s+/g, ' ').trim();

describe('when the chat greets instead of offering questions', () => {
  it('greets a person with nothing of their own and no sample', () => {
    expect(showsGreeting(false, 0, false)).toBe(true);
  });

  it('offers questions about the records once the sample is in, though the person has uploaded nothing', () => {
    expect(showsGreeting(false, 0, true)).toBe(false);
  });

  it('offers questions once the person has an upload, or has put the greeting away', () => {
    expect(showsGreeting(false, 1, false)).toBe(false);
    expect(showsGreeting(true, 0, false)).toBe(false);
  });
});

describe('what an empty conversation shows', () => {
  const draw = (greeting: boolean) => renderToStaticMarkup(
    <WelcomeCard greeting={greeting} suggestions={['What changed since my last blood test?']} busy={false} onAsk={() => undefined} onHelp={() => undefined} onAdd={() => undefined} />,
  );
  // What is read without opening anything: the fold's own words are left out, its name stays.
  const open = (html: string) => text(html.replace(/<details[\s\S]*?<\/details>/g, m => m.match(/<summary[\s\S]*?<\/summary>/)![0]));

  it('greets in under 120 words, with four questions and the rest of the small print folded', () => {
    const html = draw(true);
    expect(open(html).split(' ').length).toBeLessThan(120);
    const questions = HELP_TOPICS.filter(topic => GREETING_TOPICS.includes(topic.id)).map(topic => topic.question);
    expect(questions).toHaveLength(4);
    for (const q of questions) expect(text(html)).toContain(q);
    expect(HELP_TOPICS.filter(topic => !GREETING_TOPICS.includes(topic.id)).some(topic => text(html).includes(topic.question))).toBe(false);
    expect(open(html)).toContain('Answers come only from your own documents, and are not medical advice.');
    expect(open(html)).not.toContain('Each question sends your words');
    expect(text(html)).toContain('Each question sends your words');
  });

  it('draws its two actions as rectangles, one filled and one outlined, and nothing as a pill', () => {
    const html = draw(true);
    expect(html).not.toContain('rounded-full');
    expect(html).toMatch(/<button[^>]*class="rounded [^"]*bg-brand-600[^"]*"[^>]*>Add a document<\/button>/);
    expect(html).toMatch(/<a href="\/demo"[^>]*class="rounded [^"]*border [^"]*"[^>]*>Look around the demo<\/a>/);
  });

  it('offers the person\'s own questions as plain links once there are records, with the same line under them', () => {
    const html = draw(false);
    expect(html).not.toContain('rounded-full');
    expect(text(html)).toContain('What changed since my last blood test?');
    expect(text(html)).not.toContain('Welcome to Spine');
    expect(open(html)).toContain('Answers come only from your own documents, and are not medical advice.');
  });
});
