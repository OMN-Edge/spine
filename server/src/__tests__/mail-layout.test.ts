import { publicUrl } from 'spine-core/config.js';
import { describe, expect, it } from 'vitest';
import { composeMail } from '../mail/layout.js';
import { named } from '../mail/i18n.js';
import { accessRequestMail, remindersDueMail, resetMail } from '../identity/index.js';
import { accessMail } from '../identity/index.js';

describe('the mail layout', () => {
  it('puts the link in both parts, as a button and as an address, and fetches only the mark from its own origin', () => {
    const m = resetMail('a@example.org', 'https://x.example/reset#tok');
    expect(m.text).toContain('https://x.example/reset#tok');
    expect(m.html).toContain('href="https://x.example/reset#tok"');
    expect(m.html).not.toMatch(/<script|<link|url\(/i);
    const srcs = [...m.html!.matchAll(/<img[^>]*src="([^"]+)"/g)].map(x => x[1]);
    expect(srcs).toHaveLength(2);
    for (const src of srcs) expect(src).toMatch(new RegExp(`^${publicUrl('/icons/').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}mail-mark(-dark)?\\.png$`));
  });

  it('lets only the address break anywhere, not the sentence before it', () => {
    const html = resetMail('a@example.org', 'https://x.example/reset#tok').html!;
    const paste = /<p[^>]*>[^<]*<br><a[^>]*>/.exec(html)?.[0] ?? '';
    expect(paste).toMatch(/<a [^>]*word-break:break-all/);
    expect(paste).not.toMatch(/<p [^>]*word-break:break-all/);
  });

  it('escapes what a message is built from', () => {
    const m = accessMail('a@example.org', 'seatTaken', { email: '<b>"x"</b>&co@example.org' });
    expect(m.html).not.toContain('<b>');
    expect(m.html).toContain('&lt;b&gt;&quot;x&quot;&lt;/b&gt;&amp;co@example.org');
    const c = composeMail({ to: 'a@example.org', subject: 's', heading: 'h', intro: ['i'], action: { label: 'go', url: 'https://x.example/?a=1&b="2"' } });
    expect(c.html).toContain('href="https://x.example/?a=1&amp;b=&quot;2&quot;"');
  });

  it('lists details and reads in order as text', () => {
    const m = accessRequestMail('a@example.org', 'https://x.example/share-requests/1', '2026-01-01T00:00:00Z', 'IT');
    expect(m.html).toContain('>When<');
    expect(m.text.indexOf('Someone opened a share link')).toBeLessThan(m.text.indexOf('https://x.example/share-requests/1'));
    // The country of the visitor's address, never the address; and the code to compare, as the approval page says.
    expect(m.text).toContain('From: Italy');
    expect(m.text).toContain('ask them for the code on their screen');
  });

  it('greets the reader by the account’s name, in both parts and escaped, and by nothing where it has none', () => {
    const m = resetMail({ email: 'a@example.org', language: 'ro', display_name: 'Ana <b>Pop</b>' }, 'https://x.example/reset#tok');
    expect(m.text).toContain('Bună, Ana <b>Pop</b>,');
    expect(m.html).toContain('Bună, Ana &lt;b&gt;Pop&lt;/b&gt;,');
    expect(resetMail({ email: 'a@example.org', display_name: '  ' }, 'https://x.example/reset#tok').text).not.toContain('Hello');
    expect(resetMail('a@example.org', 'https://x.example/reset#tok').text).not.toContain('Hello');
  });

  it('names the other account by its name and its address, or its address alone', () => {
    expect(accessMail('a@example.org', 'promoted', { email: named({ email: 'm@example.org', display_name: 'Mihai Ionescu' }) }).text).toContain('Mihai Ionescu (m@example.org) took over their own records');
    expect(named({ email: 'm@example.org', display_name: null })).toBe('m@example.org');
  });

  it('lines the mark and the footer up with the card’s words, and gives a fact’s name the room it needs', () => {
    const html = accessRequestMail('a@example.org', 'https://x.example/share-requests/1', '2026-01-01T00:00:00Z', 'IT').html!;
    expect(html).toContain('padding:0 0 20px 29px;');
    expect(html).toMatch(/padding:20px 29px 0;[^"]*text-align:left;/);
    expect(html).not.toContain('text-align:center');
    expect(html).not.toContain('width:38%');
    expect(html).toMatch(/white-space:nowrap;padding-right:16px;vertical-align:top;">When</);
  });

  it('has a dark scheme and a hidden preview line', () => {
    const m = remindersDueMail('a@example.org', 2);
    expect(m.html).toContain('prefers-color-scheme: dark');
    expect(m.html).toContain('2 reminders are due');
  });
});
