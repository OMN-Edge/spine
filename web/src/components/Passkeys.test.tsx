import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { saidItOpensRecords } from '../crypto/passkey-prf';
import { PasskeyAnswer } from './Passkeys';

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();

/**
 * A password manager's extension can take the request for a passkey before the device's own prompt, and the passkey it keeps signs in
 * and usually cannot open the records. The account page says what is known, when it is known, and never more than that.
 */
describe('what a new passkey says of opening the records', () => {
  it('is believed only when it says yes', () => {
    expect(saidItOpensRecords({ clientExtensionResults: { prf: { enabled: true } } })).toBe(true);
    expect(saidItOpensRecords({ clientExtensionResults: { prf: { enabled: false } } })).toBe(false);
    expect(saidItOpensRecords({ clientExtensionResults: { prf: {} } })).toBe(false);
    expect(saidItOpensRecords({ clientExtensionResults: {} })).toBe(false);
    expect(saidItOpensRecords({})).toBe(false);
  });
});

describe('what the account page says of a passkey opening the records', () => {
  it('says it can, and how, for one that said so when it was made', () => {
    const html = renderToStaticMarkup(<PasskeyAnswer opens="can" />);
    expect(text(html)).toBe('This passkey can open your records. To use it for that, choose "Open my records with it".');
    expect(html).not.toContain('role="note"');
  });

  it('does not say it cannot for one that said nothing: it says how to find out', () => {
    const html = renderToStaticMarkup(<PasskeyAnswer opens="unknown" />);
    expect(text(html)).toContain('It may not be able to open your records');
    expect(text(html)).toContain('password manager');
    expect(text(html)).toContain('To find out, choose "Open my records with it".');
    expect(text(html)).not.toContain('cannot open your records');
  });

  it('says it cannot, and what to do, as a notice and not an error, for one that was asked and gave nothing', () => {
    const html = renderToStaticMarkup(<PasskeyAnswer opens="cannot" />);
    expect(text(html)).toContain('it cannot open your records');
    expect(text(html)).toContain('add one kept by this device instead (its fingerprint, face or PIN), and remove this one');
    expect(html).toContain('role="note"');
    expect(html).not.toContain('text-red-600');
  });
});
