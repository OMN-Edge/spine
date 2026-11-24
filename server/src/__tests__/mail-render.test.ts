import { afterEach, describe, expect, it } from 'vitest';
import { INTERFACE_LANGUAGES } from 'spine-core/languages.js';
import { accessRequestMail, approvedMail, cardOpenedMail, cardReviewMail, remindersDueMail, resetMail, verificationMail, signInCodeMail, CHANGES, newSignInMail, securityChangeMail, type Change } from '../identity/index.js';
import { withdrawalAcceptedMail, withdrawalDeclinedMail, withdrawalReceivedMail } from '../billing/withdrawal-mail.js';
import { invoiceReadyMail } from '../billing/invoice-mail.js';
import { nudgeMail, trialEndsMail, welcomeMail } from '../lifecycle.js';
import { isTimeZone, mailMoment } from '../mail/when.js';

/**
 * How every mail reads and looks: dates, times, amounts and countries in the reader's language (never 2026-01-01 or "14:05 (UTC)" where the reader's
 * zone is known), a time on the reader's clock, the contact address wherever a mail says to write, the site's pine and squarer button rather than the
 * old teal pill, and a way to stop the mails that can be stopped.
 */
const at = '2026-11-22T14:05:00Z';
const everyMail = (language: string, time_zone: string | null = 'Europe/Bucharest') => {
  const to = { email: 'a@example.org', language, time_zone };
  return {
    verification: verificationMail(to, 'https://x.example/verify#t'), approved: approvedMail(to, 'https://x.example/login'), reset: resetMail(to, 'https://x.example/reset#t'),
    cardOpened: cardOpenedMail(to, at, 'DE'), cardReview: cardReviewMail(to), reminders: remindersDueMail(to, 2),
    access: accessRequestMail(to, 'https://x.example/share-requests/1', at, '203.0.113.9'), signIn: newSignInMail(to, at), code: signInCodeMail(to, '482913'),
    security: securityChangeMail(to, 'passwordChanged' as Change, at), welcome: welcomeMail(to), nudge: nudgeMail(to, 'user-1'),
    trial: trialEndsMail(to, 'user-1', { endsOn: '2026-12-06', pages: 4, questions: 1, translated: 0, fits: 'essential' }),
    invoice: invoiceReadyMail(to, 'SPN-00042', false), received: withdrawalReceivedMail(to, at), accepted: withdrawalAcceptedMail(to, 5929, 'eur'), declined: withdrawalDeclinedMail(to, null),
  };
};

describe('the mail as it reads', () => {
  afterEach(() => { delete process.env.SPINE_OPERATOR_CONTACT; });

  it('writes no date as 2026-11-22 and no time as UTC when the reader’s zone is known, in any language', () => {
    for (const lang of INTERFACE_LANGUAGES) {
      for (const [name, m] of Object.entries(everyMail(lang))) {
        expect(m.text, `${lang} ${name}`).not.toMatch(/\b20\d\d-\d\d-\d\d\b/);
        expect(m.text, `${lang} ${name}`).not.toMatch(/\bUTC\b/);
      }
    }
  });

  it('says a time on the reader’s clock and names the zone; with no zone known it says UTC', () => {
    expect(everyMail('en').signIn.text).toContain('22 November 2026 at 16:05 (Eastern European Standard Time)');
    expect(everyMail('ro').signIn.text).toContain('22 noiembrie 2026');
    expect(everyMail('en', null).signIn.text).toContain('22 November 2026 at 14:05 (UTC)');
    expect(everyMail('de').trial.text).toContain('6. Dezember 2026');
    expect(mailMoment('en', at, 'Not/AZone')).toContain('(UTC)');
    for (const bad of ['', 'Europe/Nowhere', 'x'.repeat(80), 'Europe/Bucharest; drop', 5, null]) expect(isTimeZone(bad)).toBe(false);
    expect(isTimeZone('America/New_York')).toBe(true);
  });

  it('names the country and the amount in the reader’s language', () => {
    expect(everyMail('ro').cardOpened.text).toContain('din Germania');
    expect(everyMail('ro').cardOpened.text).not.toContain('Germany');
    expect(everyMail('de').accepted.text).toMatch(/59,29\s€/u); // Intl puts a no-break space before the sign
    expect(everyMail('en').accepted.text).toContain('€59.29');
  });

  it('gives the contact address where it says to write, and in every footer, when the operator has one', () => {
    process.env.SPINE_OPERATOR_CONTACT = 'help@example.org';
    const mails = everyMail('en');
    expect(mails.declined.text).toContain('write to us at help@example.org');
    for (const [name, m] of Object.entries(mails)) expect(m.text, name).toContain('Questions? Write to help@example.org.');
    delete process.env.SPINE_OPERATOR_CONTACT;
    expect(everyMail('en').declined.text).toContain('/terms');
  });

  it('warns before a reset that only the recovery kit keeps what is stored, and shows a sign-in code large and alone', () => {
    const mails = everyMail('en');
    expect(mails.reset.text).toContain('Have your recovery kit at hand');
    expect(mails.code.html).toMatch(/letter-spacing:0\.18em[^>]*>482913</);
    expect(mails.code.text).not.toContain('Code: ');
  });

  it('lets the reader stop the mails that can be stopped, from the footer, and no other', () => {
    const mails = everyMail('en');
    for (const name of ['nudge', 'trial'] as const) {
      expect(mails[name].html).toContain('Stop these emails');
      expect(mails[name].text).toMatch(/Stop these emails: https?:\/\/\S+\/unsubscribe#/);
      expect(mails[name].text.split('\n--\n')[0]).not.toContain('/unsubscribe');
    }
    expect(mails.signIn.html).not.toContain('Stop these emails');
  });

  it('is drawn in the site’s pine with a squarer button, not the old teal pill', () => {
    for (const m of Object.values(everyMail('en'))) {
      expect(m.html).not.toContain('#0f766e');
      expect(m.html).not.toContain('999px');
    }
    expect(everyMail('en').signIn.html).toContain('background:#1f4a3d');
  });

  it('gives each security mail a way to act', () => {
    const mails = everyMail('en');
    for (const m of [mails.signIn, mails.security, securityChangeMail({ email: 'a@example.org' }, Object.keys(CHANGES)[0] as Change, at)]) expect(m.text).toContain('/account');
    expect(mails.security.text).not.toContain('the person who runs this service');
  });
});
