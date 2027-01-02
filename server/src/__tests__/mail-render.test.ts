import { afterEach, describe, expect, it } from 'vitest';
import { INTERFACE_LANGUAGES } from 'spine-core/languages.js';
import { accessRequestMail, approvedMail, cardOpenedMail, cardReviewMail, remindersDueMail, resetMail, verificationMail, signInCodeMail, CHANGES, recordsErasedMail, ACCESS, accessMail, type AccessEvent, newSignInMail, securityChangeMail, type Change } from '../identity/index.js';
import { withdrawalDecidedMail } from '../plans/withdrawal-mail.js';
import { invoiceReadyMail } from '../plans/invoice-mail.js';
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
    access: accessRequestMail(to, 'https://x.example/share-requests/1', at, 'IT'), signIn: newSignInMail(to, at), code: signInCodeMail(to, '482913'),
    security: securityChangeMail(to, 'passwordChanged' as Change, at), welcome: welcomeMail(to), nudge: nudgeMail(to, 'user-1'),
    trial: trialEndsMail(to, 'user-1', { endsOn: '2026-12-06', pages: 4, questions: 1, translated: 0, fits: 'essential' }),
    invoice: invoiceReadyMail(to, { number: 'SPN-00042', credit: false, reason: 'purchase', what: 'Spine Premium', totalMinor: 3120, currency: 'EUR', renewal: { at: '2027-11-28T10:00:00.000Z', minor: 3900, currency: 'EUR' } }), withdrawn: withdrawalDecidedMail(to, { name: 'Spine Premium', plan: true, refundedMinor: 5929, currency: 'EUR', nothing: false }),
  };
};

describe('the mail as it reads', () => {
  afterEach(() => { delete process.env.SPINE_OPERATOR_CONTACT; });

  it('writes no date as 2026-11-22 and no time as UTC when the reader’s zone is known, in any language', () => {
    for (const lang of INTERFACE_LANGUAGES) {
      for (const [name, m] of Object.entries(everyMail(lang))) {
        expect(m.text, `${lang} ${name}`).not.toMatch(/\b20\d\d-\d\d-\d\d\b/);
        // An offset from UTC is how French names a zone it has no letters for ("UTC+2"); UTC itself is not the reader's clock.
        expect(m.text, `${lang} ${name}`).not.toMatch(/\bUTC\b(?![+−-])/);
      }
    }
  });

  it('says a time on the reader’s clock with the zone’s short name, in a row of its own; with no zone known it says UTC', () => {
    expect(everyMail('en').signIn.text).toContain('When: 22 November 2026 at 16:05 EET');
    expect(everyMail('de').signIn.text).toContain('22. November 2026 um 16:05 OEZ');
    expect(everyMail('de').security.text).not.toContain('))');
    expect(everyMail('en').signIn.text).not.toContain('Standard Time');
    expect(everyMail('ro').signIn.text).toContain('22 noiembrie 2026');
    expect(everyMail('en', null).signIn.text).toContain('22 November 2026 at 14:05 UTC');
    expect(everyMail('de').trial.subject).toContain('6. Dezember 2026');
    expect(mailMoment('en', at, 'Not/AZone')).toMatch(/ UTC$/);
    for (const bad of ['', 'Europe/Nowhere', 'x'.repeat(80), 'Europe/Bucharest; drop', 5, null]) expect(isTimeZone(bad)).toBe(false);
    expect(isTimeZone('America/New_York')).toBe(true);
  });

  it('names the country and the amount in the reader’s language', () => {
    expect(everyMail('ro').cardOpened.text).toContain('De unde: Germania');
    expect(everyMail('ro').cardOpened.text).not.toContain('Germany');
    expect(everyMail('de').withdrawn.text).toMatch(/59,29\s€/u); // Intl puts a no-break space before the sign
    expect(everyMail('en').withdrawn.text).toContain('€59.29');
  });

  it('gives the contact address where it says to write, and in every footer, when the operator has one', () => {
    process.env.SPINE_OPERATOR_CONTACT = 'help@example.org';
    const mails = everyMail('en');
    for (const [name, m] of Object.entries(mails)) expect(m.text, name).toContain('Questions? Write to help@example.org.');
    delete process.env.SPINE_OPERATOR_CONTACT;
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

  it('ends each security mail with the step that helps for what changed: the forgot path only where the password or the mailbox is lost', () => {
    const forgot = { en: 'Forgot your password?', ro: 'Ai uitat parola?', fr: 'Mot de passe oublié ?', de: 'Passwort vergessen?' } as const;
    for (const lang of INTERFACE_LANGUAGES) {
      const to = { email: 'a@example.org', language: lang };
      for (const change of Object.keys(CHANGES) as Change[]) {
        const body = securityChangeMail(to, change, at).text.split('\n--\n')[0]!.replace(/\u00a0/g, ' ');
        const lost = change === 'passwordChanged' || change.startsWith('resetByLink');
        expect(body.includes(forgot[lang]), `${lang} ${change}`).toBe(lost);
      }
      expect(signInCodeMail(to, '482913').text.replace(/\u00a0/g, ' '), lang).not.toContain(forgot[lang]);
    }
    expect(securityChangeMail({ email: 'a@example.org' }, 'resetByLink', at).text).toContain('change the password of your mailbox first');
    expect(securityChangeMail({ email: 'a@example.org' }, 'twoFactorOff', at).text).toContain('change your password from your account page');
  });

  it('says erased records in a mail of their own, with the step that fits how, and never as a security setting', () => {
    process.env.SPINE_OPERATOR_CONTACT = 'help@example.org';
    for (const lang of INTERFACE_LANGUAGES) {
      const to = { email: 'a@example.org', language: lang };
      const settings = new Set((Object.keys(CHANGES) as Change[]).map(c => securityChangeMail(to, c, at).subject));
      for (const how of ['wiped', 'resetByLink'] as const) expect(settings.has(recordsErasedMail(to, how, at).subject), `${lang} ${how}`).toBe(false);
    }
    const wiped = recordsErasedMail({ email: 'a@example.org' }, 'wiped', at).text;
    expect(recordsErasedMail({ email: 'a@example.org' }, 'wiped', at).subject).toBe('Your records in Spine were erased');
    expect(wiped).toContain('If you saved an export');
    expect(wiped).toContain('change your password from your account page');
    expect(wiped).toContain('Questions? Write to help@example.org.');
    expect(recordsErasedMail({ email: 'a@example.org' }, 'resetByLink', at).text).toContain('change the password of your mailbox first');
    expect(Object.keys(CHANGES)).not.toContain('wiped');
  });

  it('says in the subject what changed, a subject for each change, short enough for a phone', () => {
    // A change whose sentence would say no more than its subject has none: the heading is the subject.
    expect(securityChangeMail({ email: 'a@example.org' }, 'emailRecoveryOn', at).text).not.toContain('Recovery of your account');
    for (const lang of INTERFACE_LANGUAGES) {
      const subjects = (Object.keys(CHANGES) as Change[]).map(c => securityChangeMail({ email: 'a@example.org', language: lang }, c, at).subject);
      expect(new Set(subjects).size, lang).toBe(subjects.length);
      for (const subject of subjects) expect(subject.length, `${lang} ${subject}`).toBeLessThanOrEqual(52);
    }
    expect(securityChangeMail({ email: 'a@example.org', language: 'ro' }, 'twoFactorOff', at).subject).toBe('Autentificarea în doi pași a fost dezactivată');
  });

  it('shows in the inbox a line that is not the subject, stopped before the body, and the sign-in code in the subject', () => {
    const preview = (html: string) => /<div style="display:none[^>]*>(.*?)(&#847;|<\/div>)/.exec(html)?.[1] ?? '';
    for (const lang of INTERFACE_LANGUAGES) {
      for (const [name, m] of Object.entries(everyMail(lang))) {
        expect(m.html, `${lang} ${name}`).toMatch(/(&#847;&zwnj;&nbsp;){90}<\/div>/);
        expect(preview(m.html!).length, `${lang} ${name}`).toBeGreaterThan(0);
        expect(preview(m.html!), `${lang} ${name}`).not.toBe(m.subject);
      }
    }
    const code = everyMail('ro').code;
    expect(code.subject).toBe('482913 este codul tău de autentificare Spine');
    expect(preview(code.html!)).toContain('cinci minute');
  });

  it('puts no hour in the mails about access and seats, where it is evidence of nothing', () => {
    for (const lang of INTERFACE_LANGUAGES) {
      for (const event of Object.keys(ACCESS) as AccessEvent[]) {
        expect(accessMail({ email: 'a@example.org', language: lang, time_zone: 'Europe/Bucharest' }, event, { email: 'b@example.org' }).text.split('\n--\n')[0], `${lang} ${event}`).not.toMatch(/\d{1,2}:\d\d/);
      }
    }
  });

  it('says in a new sign-in which browser it was and from which country, and leaves out a row it does not know', () => {
    const agent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
    const full = newSignInMail({ email: 'a@example.org', language: 'ro', time_zone: 'Europe/Bucharest' }, at, { agent, country: 'IT' }).text;
    expect(full).toContain('Browser: Chrome · Windows');
    expect(full).toContain('De unde: Italia');
    const bare = newSignInMail({ email: 'a@example.org' }, at, { agent: 'curl/8.0', country: null }).text;
    expect(bare).toContain('When: ');
    expect(bare).not.toMatch(/Browser:|From:/);
    expect(full).not.toMatch(/\d+\.\d+\.\d+\.\d+/);
  });

  it('names each button for the page it opens, one label for one page, and gives no button where there is nothing to do', () => {
    const to = { email: 'a@example.org' };
    const mails = [...Object.values(everyMail('en')), ...(Object.keys(ACCESS) as AccessEvent[]).map(e => accessMail(to, e, { email: 'b@example.org' })), cardReviewMail(to), withdrawalDecidedMail(to, { name: 'Spine Premium', plan: true, refundedMinor: 500, currency: 'EUR', nothing: false })];
    // A label opens one page wherever it is ("See your sign-ins" names the part of the account page it opens), and no button says only "Open Spine".
    const opens = new Map<string, Set<string>>();
    for (const m of mails) {
      const found = /<a href="([^"]+)" style="display:inline-block[^>]*>([^<]+)<\/a>/.exec(m.html!);
      if (!found) continue;
      opens.set(found[2], new Set([...(opens.get(found[2]) ?? []), new URL(found[1].replace(/&amp;/g, '&')).pathname]));
    }
    for (const [label, pages] of opens) expect([...pages], label).toHaveLength(1);
    expect([...opens.keys()]).not.toContain('Open Spine');
    expect(everyMail('en').cardOpened.text).toContain('/emergency');
    expect(everyMail('en').reminders.text).toContain('/reminders');
    for (const e of ['paused', 'ended', 'seatLeft'] as const) expect(accessMail(to, e, { email: 'b@example.org' }).html, e).not.toContain('display:inline-block');
  });

  it('sets French punctuation and guillemets on their word, keeps a hyphenated word whole, and never ends a paragraph on one short word', () => {
    const fr = securityChangeMail({ email: 'a@example.org', language: 'fr' }, 'passwordChanged', at);
    expect(fr.text).toContain('«\u00a0Mot de passe oublié\u00a0?\u00a0»');
    expect(fr.text).toContain('Quand\u00a0: ');
    expect(fr.html!.split('</style>')[1]).not.toMatch(/ [:;?!»]/);
    const de = resetMail({ email: 'a@example.org', language: 'de' }, 'https://x.example/reset#t').html!;
    expect(de).toContain('<span style="white-space:nowrap;">Spine-Kontos</span>');
    expect(everyMail('ro').reset.html).toMatch(/&nbsp;tale\.(<br>|<\/td>)/);
    // The last word held even when it is a hyphenated one, and a heading's hyphenated word kept whole too.
    expect(securityChangeMail({ email: 'a@example.org', language: 'de' }, 'twoFactorOn', at).html).not.toContain('nowrap;">Zwei-Faktor-Anmeldung');
    expect(nudgeMail({ email: 'a@example.org' }, 'u-1').html).toMatch(/<h1[^>]*>Had an appointment lately\?<\/h1>/);
    expect(everyMail('de').reset.html).toContain('eine&nbsp;<span style="white-space:nowrap;">E-Mail</span>.');
    expect(securityChangeMail({ email: 'a@example.org', language: 'de' }, 'emailRecoveryOff', at).html).toMatch(/<h1[^>]*>Wiederherstellung per <span style="white-space:nowrap;">E-Mail<\/span> ausgeschaltet/);
  });

  it('gives each security mail a way to act', () => {
    const mails = everyMail('en');
    for (const m of [mails.signIn, mails.security, securityChangeMail({ email: 'a@example.org' }, Object.keys(CHANGES)[0] as Change, at)]) expect(m.text).toContain('/account');
    expect(mails.security.text).not.toContain('the person who runs this service');
  });
});
