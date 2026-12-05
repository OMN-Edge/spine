import { describe, it, expect } from 'vitest';
import { waitForAnswer } from './access';

/** A visitor waiting for the owner's approval: asked every few seconds until there is an answer. */
describe('waiting for the owner to answer a visitor', () => {
  const answers = (...replies: Array<Response | 'network'>) => {
    let asked = 0;
    const fetcher = (async () => {
      const reply = replies[Math.min(asked++, replies.length - 1)]!;
      if (reply === 'network') throw new TypeError('Failed to fetch');
      return reply;
    }) as unknown as typeof fetch;
    return { fetcher, asked: () => asked };
  };
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
  const pause = async () => undefined;

  it('goes on asking after a request that failed, and takes the approval when it comes', async () => {
    const server = answers(json({ status: 'pending', wrapped_key: null }), 'network', json({ status: 'approved', wrapped_key: 'sealed-key' }));
    expect(await waitForAnswer('/x', () => true, { fetcher: server.fetcher, pause })).toEqual({ status: 'approved', wrappedKey: 'sealed-key' });
    expect(server.asked()).toBe(3);
  });

  it('ends at a refusal, at a link that ended or that the server does not know, and when the page has gone', async () => {
    expect(await waitForAnswer('/x', () => true, { fetcher: answers(json({ status: 'denied', wrapped_key: null })).fetcher, pause })).toEqual({ status: 'denied' });
    expect(await waitForAnswer('/x', () => true, { fetcher: answers(new Response('', { status: 410 })).fetcher, pause })).toEqual({ status: 'gone' });
    expect(await waitForAnswer('/x', () => true, { fetcher: answers(new Response('', { status: 404 })).fetcher, pause })).toEqual({ status: 'unknown' });
    let turns = 0;
    expect(await waitForAnswer('/x', () => turns++ < 2, { fetcher: answers(json({ status: 'pending', wrapped_key: null })).fetcher, pause })).toBeNull();
  });
});
