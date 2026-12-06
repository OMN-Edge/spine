import { describe, expect, it } from 'vitest';
import { readSettings } from '../settings.js';

const options = { instance: 'public' as const, linksKey: () => Buffer.alloc(32, 7) };
const ON = { SPINE_BILLING: 'on', STRIPE_SECRET_KEY: ['sk', 'test', 'abc'].join('_'), STRIPE_WEBHOOK_SECRET: 'whsec_x', SPINE_DOMAIN: 'billing.example.test' };

describe('billing’s settings', () => {
  it('are off unless billing is on, with nothing to say', () => {
    const problems: string[] = [];
    expect(readSettings({}, options, problems)).toEqual({ enabled: false });
    expect(problems).toEqual([]);
  });

  it('on, read the payment provider and the invoicing (the company’s own numbering by default)', () => {
    const problems: string[] = [];
    const s = readSettings(ON, options, problems);
    expect(problems).toEqual([]);
    expect(s).toMatchObject({ enabled: true, payment: { environment: 'sandbox' }, invoicing: { enabled: true, efactura: false, direct: { series: 'SPN', publicUrl: 'https://billing.example.test' } } });
  });

  it('at start-up every problem stops the process; read later, a problem of the invoicing turns the invoicing off and leaves the payments', () => {
    const all: string[] = [];
    readSettings({ ...ON, SPINE_DOMAIN: '' }, options, all);
    expect(all).toEqual([expect.stringContaining('SPINE_DOMAIN')]);
    const payments: string[] = [];
    const invoicing: string[] = [];
    const s = readSettings({ ...ON, SPINE_DOMAIN: '' }, options, payments, invoicing);
    expect(payments).toEqual([]);
    expect(s).toMatchObject({ enabled: true, invoicing: { enabled: false, problems: [expect.stringContaining('SPINE_DOMAIN')] } });
  });

  it('refuse a payment provider’s key that is not one', () => {
    const problems: string[] = [];
    expect(readSettings({ ...ON, STRIPE_SECRET_KEY: 'nonsense' }, options, problems)).toMatchObject({ enabled: true });
    expect(problems).toEqual([expect.stringContaining('STRIPE_SECRET_KEY')]);
  });
});
