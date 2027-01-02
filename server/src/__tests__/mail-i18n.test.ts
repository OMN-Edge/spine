import { beforeEach, describe, expect, it } from 'vitest';
import { INTERFACE_LANGUAGES } from 'spine-core/languages.js';
import { accessRequestMail, approvedMail, cardOpenedMail, cardReviewMail, remindersDueMail, resetMail, verificationMail } from '../identity/index.js';
import { signInCodeMail } from '../identity/index.js';
import { withdrawalDecidedMail } from '../plans/withdrawal-mail.js';
import { nudgeMail, trialEndsMail, welcomeMail } from '../lifecycle.js';
import { planEndsMail, planPausedMail, trialEndedMail } from '../plans/plan-mail.js';
import { ACCESS, CHANGES, accessMail, accountDeletedMail, recordsErasedMail, newSignInMail, securityChangeMail, type AccessEvent, type Change } from '../identity/index.js';
import { missing, recipientLanguage, tm, tmn } from '../mail/i18n.js';
import { DICTIONARIES } from '../mail/translations.js';
import { keyChangeMail, roleChangeMail, waitsMail } from '../backbone/notify.js';
import { personCodeMail, wayChangeMail } from '../backbone/people-mail.js';

const LANGS = INTERFACE_LANGUAGES.filter(l => l !== 'en');
const placeholders = (s: string) => [...new Set([...s.matchAll(/\{(\w+)\}/g)].map(m => m[1]))].sort().join(',');

/** Every message the server can send, in a language. */
function everyMail(language: string) {
  const to = { email: 'a@example.org', language };
  const at = '2026-01-01T00:00:00Z';
  return [
    verificationMail(to, 'https://x.example/verify#t'), approvedMail(to, 'https://x.example/login'), resetMail(to, 'https://x.example/reset#t'),
    cardOpenedMail(to, at, null), cardOpenedMail(to, at, 'Romania'), cardReviewMail(to),
    ...[1, 2, 5, 20, 21].map(n => remindersDueMail(to, n)),
    accessRequestMail(to, 'https://x.example/share-requests/1', at, null), accessRequestMail(to, 'https://x.example/share-requests/1', at, 'IT'),
    newSignInMail(to, at), signInCodeMail(to, '123456'),
    ...[499, null].map(refundedMinor => withdrawalDecidedMail(to, { name: 'Spine Premium', plan: true, refundedMinor, currency: 'EUR', nothing: false })), withdrawalDecidedMail(to, { name: '100 more pages', plan: false, refundedMinor: 0, currency: 'EUR', nothing: true }),
    welcomeMail(to), nudgeMail(to, 'user-1'), planPausedMail(to), planEndsMail(to, 'essential', at, null), planEndsMail(to, 'family', at, at), trialEndedMail(to), ...(['free', 'essential', 'premium'] as const).map(fits => trialEndsMail(to, 'user-1', { endsOn: '2027-01-15', pages: 12, questions: 3, translated: 1, fits })),
    ...(Object.keys(CHANGES) as Change[]).map(c => securityChangeMail(to, c, at, { email: 'b@example.org' })),
    recordsErasedMail(to, 'wiped', at), recordsErasedMail(to, 'resetByLink', at), accountDeletedMail(to, at),
    ...(Object.keys(ACCESS) as AccessEvent[]).map(e => accessMail(to, e, { email: 'b@example.org' })),
    ...(['dropbox_keyed', 'clinic_created', 'recovery_replaced', 'member_rekeyed'] as const).map(k => keyChangeMail(to, k, { clinic: 'Clinica Exemplu', app: 'Programări Exemplu', by: 'b@example.org', at })),
    roleChangeMail(to, { clinic: 'Clinica Exemplu', app: 'Programări Exemplu', by: 'b@example.org', before: 'doctor', after: 'desk', at }),
    waitsMail(to, { clinic: 'Clinica Exemplu', app: 'Programări Exemplu', by: 'b@example.org', at }),
    ...(['setup', 'device'] as const).map(p => personCodeMail(to, 'Programări Exemplu', '123456', p)),
    ...(['passkey_added', 'password_set', 'passkey_removed', 'password_removed', 'started_again', 'new_browser'] as const).map(w => wayChangeMail(to, 'Programări Exemplu', w, at)),
  ];
}

describe('mail in the languages of the screens', () => {
  beforeEach(() => missing.clear());

  it.each(LANGS)('has every string the mail uses in %s', lang => {
    everyMail(lang);
    expect([...missing]).toEqual([]);
  });

  it.each(LANGS)('has in %s the same strings as the others, each with the same {values} as its English', lang => {
    expect(Object.keys(DICTIONARIES[lang]).sort()).toEqual(Object.keys(DICTIONARIES.ro).sort());
    for (const [key, value] of Object.entries(DICTIONARIES[lang])) expect(placeholders(value), key).toBe(placeholders(key));
  });

  it.each(LANGS)('writes every message in %s with the words of that language and the link intact', lang => {
    for (const m of everyMail(lang)) {
      expect(m.html).toContain(`<html lang="${lang}">`);
      expect(m.subject).not.toMatch(/\{\w+\}/);
      expect(m.text).not.toMatch(/\{\w+\}/);
      expect(m.html).not.toMatch(/\{\w+\}/);
    }
    const english = everyMail('en');
    const translated = everyMail(lang);
    english.forEach((m, i) => expect(translated[i].subject === m.subject, `${lang} ${m.subject}`).toBe(false));
    expect(translated[0].text).toContain('https://x.example/verify#t');
  });

  it.each(['en', ...LANGS])('never opens a mail in %s with its heading said again', lang => {
    const words = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, '').split(/\s+/).filter(w => w.length > 2);
    for (const m of everyMail(lang)) {
      // Nor nearly again: the first sentence shares no more than half its words with the heading ("3 reminders are due" over "3 reminders in Spine are due.").
      const [h, first] = m.text.split('\n--\n')[0]!.split('\n\n');
      if (first && !first.includes('{')) {
        const said = new Set(words(h!));
        const own = words(first);
        expect(own.filter(w => said.has(w)).length / Math.max(own.length, 1), `${lang} ${m.subject}: ${first}`).toBeLessThanOrEqual(0.6);
      }
      const [heading, ...rest] = m.text.split('\n--\n')[0]!.split('\n\n');
      expect(rest[0]?.startsWith(heading!.replace(/\.$/, '')), `${lang} ${m.subject}`).toBe(false);
    }
  });

  it('writes an account whose language the mail is not written in in English', () => {
    expect(recipientLanguage({ email: 'a@example.org', language: 'it' })).toBe('en');
    expect(recipientLanguage({ email: 'a@example.org', language: null })).toBe('en');
    expect(recipientLanguage('a@example.org')).toBe('en');
    expect(resetMail({ email: 'a@example.org', language: 'it' }, 'https://x.example/r#t').subject).toBe('Reset your password');
  });

  it('chooses the form of a plural the language has', () => {
    const [one, other] = ['A reminder is due', '{n} reminders are due'];
    expect(tmn('ro', 1, one, other)).toBe('Ai un memento pentru azi');
    expect(tmn('ro', 2, one, other)).toBe('Ai 2 mementouri pentru azi');
    expect(tmn('ro', 19, one, other)).toBe('Ai 19 mementouri pentru azi');
    expect(tmn('ro', 20, one, other)).toBe('Ai 20 de mementouri pentru azi');
    expect(tmn('fr', 3, one, other)).toBe('3 rappels arrivent à échéance');
    expect(tmn('en', 1, one, other)).toBe(one);
    expect(tm('de', '{email} gave up their seat in your plan.', { email: 'x@y.z' })).toBe('x@y.z hat den Platz in Ihrem Tarif aufgegeben.');
  });
});

describe('the Romanian mail', () => {
  it('speaks to the reader as "tu", as the screens do, never as "dumneavoastră"', () => {
    const formal = /(?<![\p{L}-])(dumneavoastră|dvs|vă|Vă|puteți|aveți|sunteți|confirmați|primiți)(?![\p{L}])|-vă(?![\p{L}])|(?<![\p{L}])v-\p{L}|(?<![\p{L}])vi-l/u;
    expect(Object.entries(DICTIONARIES.ro).filter(([, value]) => formal.test(value)).map(([key]) => key)).toEqual([]);
  });
});
