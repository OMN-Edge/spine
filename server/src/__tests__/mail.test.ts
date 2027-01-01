import { afterEach, describe, it, expect, vi } from 'vitest';
import { MailRefusedError, createMailer, MAILERS, resetMailer, sendQuietly } from '../mail/index.js';
import { recipientOf } from '../mail/i18n.js';
import { logger } from 'spine-core/logger.js';
import { parseSender } from '../mail/adapters/brevo.js';
import { MailerConfigError, MailerDisabledError } from '../mail/types.js';
import { publicUrl, ConfigError } from 'spine-core/config.js';
import { loadConfig, loadMailConfig, loadRegistrationMode } from '../config.js';
import { resetMail, verificationMail } from '../identity/index.js';
import { invoiceReadyMail } from '../plans/invoice-mail.js';
import { withdrawalReceivedMail } from '../plans/withdrawal-mail.js';

/** A mail's own words, without the footer every mail ends with (why it was sent, that it never carries the records, how to reach the operator). */
const bodyOf = (text: string) => text.split('\n--\n')[0];

describe('createMailer — the registry', () => {
  it('lists the adapters that exist', () => {
    expect(MAILERS.sort()).toEqual(['brevo', 'none', 'outbox']);
  });

  it('names the valid set when the adapter is unknown', () => {
    expect(() => createMailer({ adapter: 'sendgrid' })).toThrow(/expected one of brevo, none, outbox/);
  });
});

describe('the none adapter', () => {
  it('reports itself disabled and refuses to send', async () => {
    const mailer = createMailer({ adapter: 'none' });
    expect(mailer.enabled).toBe(false);
    await expect(mailer.send({ to: 'a@b.co', subject: 's', text: 't' })).rejects.toBeInstanceOf(MailerDisabledError);
  });
});

describe('the brevo adapter', () => {
  const ok = () => vi.fn().mockResolvedValue(new Response('{}', { status: 201 }));
  const config = (fetchImpl: typeof fetch) => ({
    adapter: 'brevo', apiKey: 'xkeysib-test', sender: 'Notices <notices@example.com>', fetchImpl,
  });

  it('posts one request to Brevo with the key in a header, not the body', async () => {
    const fetchImpl = ok();
    await createMailer(config(fetchImpl)).send({ to: 'user@example.com', subject: 'Hello', text: 'Body' });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('https://api.brevo.com/v3/smtp/email');
    expect(init.headers['api-key']).toBe('xkeysib-test');
    expect(init.body).not.toContain('xkeysib-test');
    expect(JSON.parse(init.body)).toEqual({
      sender: { name: 'Notices', email: 'notices@example.com' },
      to: [{ email: 'user@example.com' }],
      subject: 'Hello',
      textContent: 'Body',
    });
  });

  it('sends a reply-to and the two unsubscribe headers when the message has them, and nothing else of the kind', async () => {
    const fetchImpl = ok();
    await createMailer(config(fetchImpl)).send({ to: 'a@b.co', subject: 's', text: 't', replyTo: 'support@example.com', unsubscribe: { url: 'https://x.example/api/mail/unsubscribe/tok' } });
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body)).toMatchObject({
      replyTo: { email: 'support@example.com' },
      headers: { 'List-Unsubscribe': '<https://x.example/api/mail/unsubscribe/tok>', 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
    });
  });

  it('has no way to attach anything', async () => {
    const fetchImpl = ok();
    // A message cannot carry an attachment: the type has no such field, and the
    // request is built only from the fields it does have.
    await createMailer(config(fetchImpl)).send({
      to: 'a@b.co', subject: 's', text: 't',
      ...({ attachment: [{ name: 'scan.pdf', content: 'x' }] } as object),
    });
    const body = JSON.parse(fetchImpl.mock.calls[0][1].body);
    expect(Object.keys(body).sort()).toEqual(['sender', 'subject', 'textContent', 'to']);
  });

  it('rejects on a non-2xx, naming the status but never the message or recipient', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response('{"message":"invalid recipient secret@example.com"}', { status: 400 }),
    );
    const failure = createMailer(config(fetchImpl)).send({
      to: 'secret@example.com', subject: 's', text: 'https://x/reset#live-token',
    });

    await expect(failure).rejects.toThrow('status 400');
    await expect(failure).rejects.not.toThrow(/secret@example\.com|live-token/);
  });

  it('says apart a message refused for what it is from one that could not go now, by the word of the refusal', async () => {
    const answered = (status: number, body: string) => createMailer(config(vi.fn().mockResolvedValue(new Response(body, { status })))).send({ to: 'secret@example.com', subject: 's', text: 't' }).then(() => null, (err: Error) => err);
    const refused = await answered(400, '{"code":"invalid_parameter","message":"secret@example.com is not valid"}');
    expect(refused).toBeInstanceOf(MailRefusedError);
    expect(refused!.message).not.toContain('secret');
    for (const [status, body] of [[400, '{"code":"not_enough_credits"}'], [400, 'not json'], [401, '{"code":"unauthorized"}'], [429, '{"code":"invalid_parameter"}'], [503, '{}']] as const) {
      const passing = await answered(status, body);
      expect(passing, body).toBeInstanceOf(Error);
      expect(passing, body).not.toBeInstanceOf(MailRefusedError);
    }
  });

  it('does not retry', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response('{}', { status: 503 }));
    await createMailer(config(fetchImpl)).send({ to: 'a@b.co', subject: 's', text: 't' }).catch(() => {});
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('refuses to construct without a key or a sender', () => {
    expect(() => createMailer({ adapter: 'brevo', sender: 'a@b.co' })).toThrow(/BREVO_API_KEY/);
    expect(() => createMailer({ adapter: 'brevo', apiKey: 'k' })).toThrow(/SPINE_MAIL_SENDER/);
  });
});

describe('parseSender', () => {
  it('reads both forms', () => {
    expect(parseSender('Notices <n@example.com>')).toEqual({ name: 'Notices', email: 'n@example.com' });
    expect(parseSender('"Account Notice" <n@example.com>')).toEqual({ name: 'Account Notice', email: 'n@example.com' });
    expect(parseSender('n@example.com')).toEqual({ email: 'n@example.com' });
  });

  it('rejects something that is not an address', () => {
    expect(() => parseSender('not an address')).toThrow(MailerConfigError);
  });
});

/** P3: open signup verifies addresses by mail, so it cannot start without a mailer. */
describe('registration and mailer configuration', () => {
  const base = { SESSION_SECRET: 'a'.repeat(32) };

  it('defaults to operator registration and no mailer, which boots', () => {
    const config = loadConfig({ ...base });
    expect(config.registration).toBe('operator');
    expect(config.mail.adapter).toBe('none');
  });

  it('refuses open registration with no mailer', () => {
    expect(() => loadConfig({ ...base, SPINE_REGISTRATION: 'open' })).toThrow(
      /SPINE_REGISTRATION=open needs a mailer/,
    );
  });

  it('accepts open registration with brevo fully configured', () => {
    const config = loadConfig({
      ...base, SPINE_REGISTRATION: 'open', SPINE_MAILER: 'brevo',
      BREVO_API_KEY: 'k', SPINE_MAIL_SENDER: 'Notices <n@example.com>', SPINE_DOMAIN: 'spine.example.com',
    });
    expect(config.registration).toBe('open');
    expect(config.mail).toMatchObject({ adapter: 'brevo', apiKey: 'k' });
  });

  it('reports each missing piece of a brevo setup', () => {
    try {
      loadConfig({ ...base, SPINE_MAILER: 'brevo' });
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(ConfigError);
      const message = (err as Error).message;
      expect(message).toContain('BREVO_API_KEY');
      expect(message).toContain('SPINE_MAIL_SENDER');
      expect(message).toContain('SPINE_DOMAIN');
    }
  });

  it('rejects an unknown registration mode', () => {
    expect(() => loadConfig({ ...base, SPINE_REGISTRATION: 'invite' })).toThrow(/SPINE_REGISTRATION/);
  });

  it('reads the mail and registration sections without the session secret', () => {
    expect(loadMailConfig({}).adapter).toBe('none');
    expect(loadRegistrationMode({})).toBe('operator');
  });
});

describe('publicUrl', () => {
  it('is https for a real host and http for localhost', () => {
    expect(publicUrl('/x', { SPINE_DOMAIN: 'spine.example.com' })).toBe('https://spine.example.com/x');
    expect(publicUrl('/x', {})).toBe('http://localhost:3000/x');
    expect(publicUrl('/x', { SPINE_DOMAIN: '127.0.0.1:3000' })).toBe('http://127.0.0.1:3000/x');
  });
});

/**
 * P8: mail carries an address and a link. The wording must say nothing about what
 * this system holds — the subject is visible to the provider and to anyone who
 * sees the inbox.
 */
describe('the mail text', () => {
  const messages = [
    verificationMail('a@b.co', 'https://x.example/verify#t'),
    resetMail('a@b.co', 'https://x.example/reset#t'),
  ];

  it('mentions nothing clinical', () => {
    for (const m of messages) {
      expect(`${m.subject} ${bodyOf(m.text)}`).not.toMatch(/medic|health|record|document|patient|clinic|doctor/i);
    }
  });

  it('carries the link and the address and nothing else of substance', () => {
    expect(messages[0].text).toContain('https://x.example/verify#t');
    expect(messages[1].text).toContain('https://x.example/reset#t');
    expect(Object.keys(messages[0]).sort()).toEqual(['html', 'subject', 'text', 'to']);
  });
});

describe('the mail about an invoice', () => {
  const to = (language: string) => ({ email: 'a@b.co', language });
  /** The body with the spaces Intl puts before a currency's sign (no-break, narrow) as plain ones, so a sentence can be compared as it is read. */
  const said = (text: string) => bodyOf(text)!.replace(/[\u00a0\u202f]/g, ' ');

  it('names the document and links to the account’s invoices page, in the account’s language, with nothing attached and nothing clinical', () => {
    for (const language of ['en', 'ro', 'fr', 'de']) {
      for (const credit of [false, true]) {
        const m = invoiceReadyMail(to(language), { number: 'SPN-00042', credit, reason: credit ? null : 'purchase', what: 'Spine Premium', totalMinor: credit ? -3120 : 3120, currency: 'EUR', renewal: credit ? null : { at: '2027-11-28T10:00:00.000Z', minor: 3900, currency: 'EUR' } });
        expect(m.text).toContain('SPN-00042');
        expect(m.text).toContain('/account/invoices');
        // A receipt, not a report on the invoicing: no word of the tax authority's space, and the subject does not announce a document's state.
        expect(`${m.subject} ${bodyOf(m.text)}`).not.toMatch(/ANAF|SPV|e-Factura/i);
        expect(m.subject).not.toContain('SPN-00042');
        expect(`${m.subject} ${bodyOf(m.text)}`).not.toMatch(/medic|health|record|document|patient|clinic|doctor/i);
        expect(Object.keys(m).sort()).toEqual(['html', 'subject', 'text', 'to']);
      }
    }
    expect(invoiceReadyMail(to('en'), { number: 'SPN-00042', credit: false }).subject).toBe('Thank you for your purchase');
    expect(invoiceReadyMail(to('de'), { number: 'SPN-00042', credit: false }).subject).toBe('Vielen Dank für Ihren Kauf');
    expect(invoiceReadyMail(to('ro'), { number: 'SPN-00042', credit: true }).subject).toBe('Rambursarea ta');
  });

  it('says what was bought, for how much, and when the plan renews and at what sum, as the reader’s language writes them', () => {
    const bought = { number: 'SPN-00042', credit: false, reason: 'purchase' as const, what: 'Spine Premium', totalMinor: 3120, currency: 'EUR', renewal: { at: '2027-11-28T10:00:00.000Z', minor: 3900, currency: 'EUR' } };
    expect(said(invoiceReadyMail(to('en'), bought).text)).toContain('You bought Premium for €31.20. It renews on 28 November 2027 at €39.00.');
    expect(said(invoiceReadyMail(to('ro'), bought).text)).toContain('Ai cumpărat Premium cu 31,20 €. Se reînnoiește pe 28 noiembrie 2027 cu 39,00 €.');
    expect(said(invoiceReadyMail(to('fr'), bought).text)).toContain('Vous avez acheté Premium pour 31,20 €. Prochain renouvellement le 28 novembre 2027, pour 39,00 €.');
    expect(said(invoiceReadyMail(to('de'), bought).text)).toContain('Sie haben Premium für 31,20 € gekauft. Nächste Verlängerung am 28. November 2027 für 39,00 €.');
    // A payment just after midnight in Bucharest renews on the day the screens show there, not on UTC's day before it; with no zone known the day is UTC's.
    const late = { ...bought, renewal: { at: '2027-11-28T22:30:00.000Z', minor: 3900, currency: 'EUR' } };
    expect(said(invoiceReadyMail({ ...to('en'), time_zone: 'Europe/Bucharest' }, late).text)).toContain('It renews on 29 November 2027');
    expect(said(invoiceReadyMail(to('en'), late).text)).toContain('It renews on 28 November 2027');
    expect(said(withdrawalReceivedMail({ ...to('ro'), time_zone: 'Europe/Bucharest' }, '2026-11-28T22:30:00.000Z', { name: null, plan: 'premium', interval: 'year', boughtAt: null }).text)).toContain('din 29 noiembrie 2026');
    // A thing bought once renews nothing; a plan that is ending, or whose next payment the provider could not say, names no renewal.
    const once = said(invoiceReadyMail(to('en'), { ...bought, reason: 'once', what: 'Spine page top-up (100 pages)', totalMinor: 500 }).text);
    expect(once).toContain('You bought Spine page top-up (100 pages) for €5.00.');
    expect(once).not.toContain('renews');
    expect(said(invoiceReadyMail(to('en'), { ...bought, renewal: null }).text)).not.toContain('renews');
  });

  it('gives a renewal and a change of plan their own subject and sentence: nobody pressed "buy" today', () => {
    const base = { number: 'SPN-00043', credit: false, what: 'Spine Family', totalMinor: 5780, currency: 'EUR', renewal: { at: '2027-11-28T10:00:00.000Z', minor: 8900, currency: 'EUR' } };
    const change = invoiceReadyMail(to('en'), { ...base, reason: 'change' });
    expect(change.subject).toBe('Your plan has changed');
    expect(said(change.text)).toContain('Your plan is now Family. You paid €57.80 for the change. It renews on 28 November 2027 at €89.00. You can stop it from your account, with “Cancel plan”.');
    expect(said(change.text)).not.toContain('Thank you for choosing');
    expect(invoiceReadyMail(to('ro'), { ...base, reason: 'change' }).text).toContain('Planul tău este acum Familie.');
    // The plan and the top-up by the app's words in each language, not the catalog's English on the invoice's line.
    const topup = said(invoiceReadyMail(to('ro'), { number: 'SPN-00050', credit: false, reason: 'once', what: '100 more pages', totalMinor: 500, currency: 'EUR' }).text);
    expect(topup).toContain('Ai cumpărat 100 de pagini în plus cu 5,00 €.');
    expect(said(invoiceReadyMail(to('de'), { number: 'SPN-00051', credit: false, reason: 'purchase', what: 'Spine Premium, founding price', totalMinor: 2900, currency: 'EUR' }).text)).toContain('Sie haben Premium für 29,00 € gekauft.');
    const renewed = invoiceReadyMail(to('en'), { ...base, reason: 'renewal', totalMinor: 8900 });
    expect(renewed.subject).toBe('Your plan was renewed');
    expect(said(renewed.text)).toContain('Family was renewed for €89.00. It renews on 28 November 2027 at €89.00.');
    expect(invoiceReadyMail(to('de'), { ...base, reason: 'renewal' }).subject).toBe('Ihr Tarif wurde verlängert');
    expect(invoiceReadyMail(to('fr'), { number: 'SPN-00043', credit: false, reason: 'change' }).subject).toBe('Votre offre a changé');
  });

  it('says the sum of a refund, never below nought, and says less where no document was kept', () => {
    const refund = said(invoiceReadyMail(to('en'), { number: 'SPN-00044', credit: true, what: 'Spine Premium', totalMinor: -3120, currency: 'EUR' }).text);
    expect(refund).toContain('€31.20 has been refunded to you. The credit note SPN-00044 is in your account');
    expect(refund).not.toMatch(/[-−]\s?€|€\s?[-−]/);
    const bare = said(invoiceReadyMail(to('en'), { number: 'SPN-00045', credit: false }).text);
    expect(bare).toContain('Your invoice SPN-00045 is in your account, ready to download as a PDF.');
    expect(bare).not.toContain('Thank you for choosing');
    expect(bare).not.toMatch(/€|bought/);
    expect(said(invoiceReadyMail(to('en'), { number: 'SPN-00046', credit: true }).text)).toContain('Your payment has been refunded. The credit note SPN-00046 is in your account');
  });
});

describe('sendQuietly — a mail nobody waits on', () => {
  afterEach(() => { resetMailer(null); vi.restoreAllMocks(); });

  it('says whether it was sent; with no mailer it sends nothing; a failure leaves a line with the reason and none of the message', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const message = { to: 'someone@example.com', subject: 'Reset', text: 'https://spine.example/reset#secret-token' };

    resetMailer({ enabled: false, async send() { throw new Error('never called'); } });
    expect(await sendQuietly(message, 'the reset mail')).toBe(false);
    expect(warn).not.toHaveBeenCalled();

    const sent: string[] = [];
    resetMailer({ enabled: true, async send(m) { sent.push(m.to); } });
    expect(await sendQuietly(message, 'the reset mail')).toBe(true);
    expect(sent).toEqual(['someone@example.com']);

    resetMailer({ enabled: true, async send() { throw new Error('provider answered 502'); } });
    expect(await sendQuietly(message, 'the reset mail', { userId: 'u1' })).toBe(false);
    expect(warn.mock.calls).toEqual([['could not send the reset mail', { userId: 'u1', reason: 'provider answered 502' }]]);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('secret-token');
  });

  it('recipientOf takes only what a mail is addressed with', () => {
    const account = { email: 'a@example.com', language: 'ro', time_zone: 'Europe/Bucharest', display_name: 'Ana', password_hash: 'x' };
    expect(recipientOf(account)).toEqual({ email: 'a@example.com', language: 'ro', time_zone: 'Europe/Bucharest', display_name: 'Ana' });
  });
});
