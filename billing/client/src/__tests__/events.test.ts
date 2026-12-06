import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { signEvent, verifyEvent, type BillingEvent } from '../index.js';

const event: BillingEvent = { id: 'evt-1', type: 'withdrawal.decided', at: '2026-12-06T10:00:00.000Z', data: { customer: 'cust-7', refunded_minor: 1234, currency: 'EUR' } };
const body = JSON.stringify(event);
const now = Date.parse('2026-12-06T10:00:30.000Z');

describe('an event from billing is believed only with its signature', () => {
  it('reads an event signed with the app’s secret over the body as it came', () => {
    expect(verifyEvent('secret-a', signEvent('secret-a', body, now), body, now)).toEqual(event);
  });

  it('refuses another secret, a changed body, an old signature, and a missing or malformed header', () => {
    const header = signEvent('secret-a', body, now);
    expect(verifyEvent('secret-b', header, body, now)).toBeNull();
    expect(verifyEvent('secret-a', header, body.replace('1234', '9999'), now)).toBeNull();
    expect(verifyEvent('secret-a', header, body, now + 10 * 60_000)).toBeNull();
    expect(verifyEvent('secret-a', undefined, body, now)).toBeNull();
    expect(verifyEvent('secret-a', 't=abc,v1=00', body, now)).toBeNull();
    expect(verifyEvent('', header, body, now)).toBeNull();
  });

  it('refuses a signed body that is not an event', () => {
    const notEvent = JSON.stringify({ hello: 'there' });
    expect(verifyEvent('secret-a', signEvent('secret-a', notEvent, now), notEvent, now)).toBeNull();
    expect(verifyEvent('secret-a', signEvent('secret-a', 'not json', now), 'not json', now)).toBeNull();
  });

  it('signs as the contract says: t=<unix>,v1=<HMAC-SHA256 of "t.body">', () => {
    const header = signEvent('secret-a', body, now);
    expect(header).toMatch(/^t=1796551230,v1=[0-9a-f]{64}$/);
    expect(header.split('v1=')[1]).toBe(createHmac('sha256', 'secret-a').update(`1796551230.${body}`).digest('hex'));
  });
});
