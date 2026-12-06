import { describe, expect, it } from 'vitest';
import { demoUploads, envNumber, sessionLimits, sharedLimits, signupLimits, vaultLimits, waitlistSettings } from '../config.js';
import { shareReadBytesPerHour } from '../read-budget.js';
import { maxConcurrentReads } from '../read-slots.js';
import { relayAllowances } from '../relay/serve.js';

/**
 * Every number setting is read by `envNumber` (config.ts) now, where each had its own parser. What each accepts must not have moved: these are
 * the parsers as they were, run against the new readers over the edges (blank, zero, negative, a fraction, a word, Infinity, hex, a big value).
 */
const RAW = [undefined, '', ' ', '0', '-1', '1', '0.5', '1.5', '7', ' 7 ', 'abc', 'Infinity', '1e3', '0x10', '721', '100000000'];
const MB = 1024 * 1024;

const before = {
  positive: (raw: string | undefined, fallback: number, max: number) => {
    const n = Number(raw);
    return raw !== undefined && raw !== '' && Number.isFinite(n) && n > 0 ? Math.min(n, max) : fallback;
  },
  mb: (raw: string | undefined, fallback: number) => {
    const n = Number(raw);
    return Number.isFinite(n) && n >= 1 ? Math.floor(n) * MB : fallback * MB;
  },
  integer: (raw: string | undefined, fallback: number) => (Number.isInteger(Number(raw)) && Number(raw) >= 1 ? Number(raw) : fallback),
  floored: (raw: string | undefined, fallback: number) => (Number.isFinite(Number(raw)) && Number(raw) >= 1 ? Math.floor(Number(raw)) : fallback),
  whole: (raw: string | undefined, fallback: number) => (Number.isInteger(Number(raw)) && Number(raw) > 0 && (raw ?? '').trim() !== '' ? Number(raw) : fallback),
  count: (raw: string | undefined, fallback: number) => (raw !== undefined && raw.trim() !== '' && Number.isInteger(Number(raw)) && Number(raw) >= 0 ? Number(raw) : fallback),
  // Infinity was taken as a ceiling no spend reaches, which is none: it reads as none now.
  ceiling: (raw: string | undefined) => (Number(raw) > 0 && Number(raw) !== Infinity ? Number(raw) : 'off'),
};

describe('number settings', () => {
  it('each accepts exactly what its own parser did', () => {
    for (const raw of RAW) {
      const at = `"${raw}"`;
      expect(sessionLimits({ SPINE_SESSION_IDLE_HOURS: raw }).idleMs, at).toBe(before.positive(raw, 24, 24 * 30) * 60 * 60 * 1000);
      expect(sessionLimits({ SPINE_SESSION_DAYS: raw }).absoluteMs, at).toBe(before.positive(raw, 14, 90) * 24 * 60 * 60 * 1000);
      expect(vaultLimits({ SPINE_VAULT_MAX_MB: raw }).accountBytes, at).toBe(before.mb(raw, 5120));
      expect(vaultLimits({ SPINE_VAULT_MAX_OBJECT_MB: raw }).objectBytes, at).toBe(before.mb(raw, 100));
      expect(vaultLimits({ SPINE_VAULT_MAX_OBJECTS: raw }).objects, at).toBe(before.integer(raw, 50_000));
      expect(demoUploads({ SPINE_DEMO_UPLOADS: 'on', SPINE_DEMO_MAX_UPLOADS: raw, SPINE_DEMO_MAX_PAGES: raw }), at).toEqual({ uploads: before.integer(raw, 3), pages: before.integer(raw, 5) });
      expect(sharedLimits({ SPINE_SHARE_MAX_MB: raw, SPINE_SHARE_MAX_TOTAL_MB: raw, SPINE_SHARE_MAX_LIVE: raw }), at).toEqual({ partBytes: before.floored(raw, 100) * MB, totalBytes: before.floored(raw, 1024) * MB, live: before.floored(raw, 50) });
      expect(signupLimits({ SPINE_MAIL_MAX_PER_HOUR: raw, SPINE_SIGNUPS_MAX_PER_HOUR: raw }), at).toMatchObject({ mailPerHour: before.whole(raw, 120), signupsPerHour: before.whole(raw, 60) });
      const ceiling = signupLimits({ SPINE_AI_CEILING_EUR: raw }).aiCeilingEur;
      expect(ceiling > 0 ? ceiling : 'off', at).toBe(before.ceiling(raw));
      expect(waitlistSettings({ SPINE_WAITLIST_MAX: raw }).max, at).toBe(before.whole(raw, 20_000));
      expect(shareReadBytesPerHour({ SPINE_SHARE_READ_MB_PER_HOUR: raw }), at).toBe(before.integer(raw, 2048) * MB);
      expect(maxConcurrentReads({ SPINE_MAX_CONCURRENT_READS: raw }), at).toBe(before.integer(raw, 8));
      expect(relayAllowances({ SPINE_RELAY_DAILY_CALLS: raw }).dailyCalls, at).toBe(before.count(raw, 500));
    }
  });

  it('envNumber: a bad value gives the fallback, a big one is held to the most, and a fraction is refused, rounded down or kept as asked', () => {
    expect(envNumber('abc', 5)).toBe(5);
    expect(envNumber('0', 5)).toBe(5);
    expect(envNumber('0', 5, { min: 0 })).toBe(0);
    expect(envNumber('2.7', 5)).toBe(5);
    expect(envNumber('2.7', 5, { fraction: 'floor' })).toBe(2);
    expect(envNumber('2.7', 5, { fraction: 'keep' })).toBe(2.7);
    expect(envNumber('900', 5, { max: 90 })).toBe(90);
  });
});
