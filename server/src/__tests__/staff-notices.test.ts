import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAccountsStore } from 'spine-core/store/index.js';
import { resetMailer, type Mailer, type MailMessage } from '../mail/index.js';
import { buildTestApp } from './helpers/app.js';
import { createTestUser, giveJob } from './helpers/seed.js';
import { noticeNewRequest, noticeStaff } from '../staff/notices.js';

/**
 * The people who answer are told what waits by their own hours (DESIGN-10 section 5, D14): the morning mail once at the start of their day, a mail for a new
 * request at most once in fifteen minutes, nothing outside their hours, and never a name, an address or a word of what was written (SECURITY.md P8).
 */
describe('notices to the people who answer', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  let sent: MailMessage[] = [];
  const mailer: Mailer = { get enabled() { return true; }, async send(m) { sent.push(m); } };
  const store = () => getAccountsStore();
  const NONE = new Set<string>();
  beforeAll(async () => {
    app = await buildTestApp();
    const ana = await createTestUser('ana-notices@example.com');
    await giveJob(ana.email, { support: true }, true);
    await store().users.setTimeZone(ana.id, 'Europe/Bucharest');
    await store().staff.setNotices(ana.id, { days: '1111100', from: 480, to: 1080, mode: 'each' }, '2026-11-01T00:00:00Z');
    const maria = await createTestUser('maria-notices@example.com');
    await store().support.open(maria.id, { id: 'req-notice-1', key_id: 'k', wrapped_user: 'w', wrapped_support: 'w', context: 'c', opened_at: '2026-11-29T19:40:00Z' }, 'sealed-words');
  });
  afterAll(async () => { resetMailer(null); await app.close(); });
  beforeEach(() => { sent = []; resetMailer(mailer); });

  it('sends the morning mail once, at the start of the person’s day where they are, and nothing before it', async () => {
    // Monday 30 November: 07:59 in Bucharest is 05:59 UTC.
    expect(await noticeStaff(new Date('2026-11-30T05:59:00Z'), NONE)).toBe(0);
    expect(await noticeStaff(new Date('2026-11-30T06:05:00Z'), NONE)).toBe(1);
    expect(await noticeStaff(new Date('2026-11-30T06:40:00Z'), NONE)).toBe(0);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe('ana-notices@example.com');
    expect(sent[0]!.text).toMatch(/1 person waits for an answer/);
    expect(sent[0]!.text).not.toMatch(/maria|sealed-words/i);
  });

  it('tells of a clinic app and a practice waiting for review in the morning mail', async () => {
    const apps = vi.spyOn(store().apps, 'waiting').mockResolvedValue([{} as never]);
    const practices = vi.spyOn(store().practices, 'waiting').mockResolvedValue([{} as never, {} as never]);
    try {
      // Tuesday 1 December, the start of Ana's day.
      expect(await noticeStaff(new Date('2026-12-01T06:05:00Z'), NONE)).toBe(1);
      expect(sent[0]!.text).toMatch(/1 clinic app waits for review/);
      expect(sent[0]!.text).toMatch(/2 practices wait for review/);
    } finally { apps.mockRestore(); practices.mockRestore(); }
  });

  it('tells of a new request within the person’s hours, at most once in fifteen minutes, and not at night or at the weekend', async () => {
    expect(await noticeNewRequest('2026-11-30T19:00:00Z', new Date('2026-11-30T19:00:00Z'), NONE)).toBe(0);
    expect(await noticeNewRequest('2026-12-05T10:00:00Z', new Date('2026-12-05T10:00:00Z'), NONE)).toBe(0);
    expect(await noticeNewRequest('2026-12-01T09:00:00Z', new Date('2026-12-01T09:00:00Z'), NONE)).toBe(1);
    expect(await noticeNewRequest('2026-12-01T09:10:00Z', new Date('2026-12-01T09:10:00Z'), NONE)).toBe(0);
    expect(await noticeNewRequest('2026-12-01T09:20:00Z', new Date('2026-12-01T09:20:00Z'), NONE)).toBe(1);
    expect(sent.every(m => !/maria|sealed-words/i.test(m.text) && !/maria/i.test(m.subject))).toBe(true);
    expect(sent[0]!.subject).toBe('Someone wrote to support');
  });
});
