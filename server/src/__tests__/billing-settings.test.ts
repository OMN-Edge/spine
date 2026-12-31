import { onoratApi } from '@omn-edge/onorat-client';
import { describe, expect, it } from 'vitest';
import { checkBillingSettings, retiredSettings, settingsNow } from '../billing/settings.js';
import { STAND_IN, STAND_IN_ENV } from './helpers/billing.js';

/** The settings of the plans: off unless said, then all needed, and an address that the key may travel to. */
describe('billing’s settings', () => {
  const check = (env: NodeJS.ProcessEnv, instance: 'public' | 'private' = 'public') => { const problems: string[] = []; const { enabled } = checkBillingSettings(env, instance, problems); return { enabled, problems }; };

  it('are off unless said, and then say each that is missing', () => {
    expect(check({})).toEqual({ enabled: false, problems: [] });
    expect(check({ SPINE_BILLING: 'maybe' }).problems).toEqual(['SPINE_BILLING is "maybe"; expected on or off']);
    expect(check({ SPINE_BILLING: 'on' })).toEqual({ enabled: true, problems: ['SPINE_BILLING_URL', 'SPINE_BILLING_KEY', 'SPINE_BILLING_EVENTS_SECRET'].map(n => `${n} is required when SPINE_BILLING=on`) });
    expect(check(STAND_IN_ENV)).toEqual({ enabled: true, problems: [] });
    expect(() => settingsNow({})).toThrow(/SPINE_BILLING is off/);
  });

  it('take an https address alone (http to this machine, by the names the client itself takes), with or without its last slash', () => {
    const at = (url: string) => check({ ...STAND_IN_ENV, SPINE_BILLING_URL: url }).problems;
    for (const good of ['https://billing.example.com', 'https://billing.example.com/', 'http://localhost:4100', 'http://127.0.0.1:4100']) expect(at(good), good).toEqual([]);
    for (const bad of ['http://billing.example.com', 'http://localhost.example.com', 'billing.example.com', 'https://user:word@billing.example.com', 'https://billing.example.com/v1', 'https://billing.example.com/?a=1', 'ftp://billing.example.com', 'http://[::1]:4100']) expect(at(bad).length, bad).toBeGreaterThan(0);
    expect(settingsNow({ ...STAND_IN_ENV, SPINE_BILLING_URL: `${STAND_IN.url}/` }).url).toBe(STAND_IN.url);
    // An address that passes here is one the client makes calls to: it checks its own, on every call.
    for (const url of ['https://billing.example.com', 'http://localhost:4100', 'http://127.0.0.1:4100']) expect(() => onoratApi({ url: settingsNow({ ...STAND_IN_ENV, SPINE_BILLING_URL: url }).url, key: 'k' }), url).not.toThrow();
  });

  it('do not go with a private instance, and never repeat a secret in a problem', () => {
    expect(check(STAND_IN_ENV, 'private').problems.join()).toContain('SPINE_INSTANCE=private');
    expect(check({ ...STAND_IN_ENV, SPINE_BILLING_URL: 'nonsense' }, 'private').problems.join()).not.toMatch(new RegExp(`${STAND_IN.key}|${STAND_IN.eventsSecret}`));
  });

  it('name what is left of the billing Spine ran itself, by name alone', () => {
    expect(retiredSettings({ STRIPE_SECRET_KEY: 'x', BILLYOU_API_KEY: ' ', ANAF_CLIENT_SECRET: 'y', ...STAND_IN_ENV })).toEqual(['STRIPE_SECRET_KEY', 'ANAF_CLIENT_SECRET']);
  });
});
