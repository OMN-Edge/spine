import { describe, it, expect } from 'vitest';
import { keyIn, onAddressChange, waitForAnswer } from './access';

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

/** What a link's address holds after its `#`: an address that never had a key, or whose key the tab has forgotten, is not called damaged. */
describe('the key in a link’s address', () => {
  const key = 'A'.repeat(42) + 'b';
  it('is read when it is one', () => {
    expect(keyIn(`#${key}`)).toEqual({ key, given: true });
  });
  it('tells an address with no key from one whose key is not one', () => {
    expect(keyIn('')).toEqual({ key: null, given: false });
    expect(keyIn('#')).toEqual({ key: null, given: false });
    expect(keyIn('#abc')).toEqual({ key: null, given: true });
  });
});

/** A phone's browser that brings back the tab already open on a link, with the key in its address and no reload (iPhone's Safari). */
describe('a key that arrives in the address of a page already open', () => {
  const key = '#' + 'A'.repeat(43);
  it('opens the link again with it, where the page could not', () => {
    expect(onAddressChange('keyless', key)).toBe('try-again');
    expect(onAddressChange('broken', key)).toBe('try-again');
    expect(onAddressChange('needed', key)).toBe('try-again');
  });
  it('is taken out of the bar where the link is open, and nothing is done for an address with no key', () => {
    expect(onAddressChange('open', key)).toBe('take-out');
    expect(onAddressChange('keyless', '')).toBe('nothing');
  });
});
