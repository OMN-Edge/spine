import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { I18nProvider } from '../i18n';
import { LinkActionsView, type LinkAddress } from './ShareLinkActions';

/** What is done with a link for as long as it lives (T-60): send it, copy its address, print it with a code. Invented address. */
const address = { url: 'https://spine.example/share/0000#k3y', by: 'Ana Invented', note: null };
const draw = (a: Exclude<LinkAddress, null>, canSend: boolean, shown = false) => renderToStaticMarkup(
  <I18nProvider><LinkActionsView address={a} canSend={canSend} copied={false} shown={shown} paperFailed={false} onSend={() => {}} onCopy={() => {}} onPaper={() => {}} /></I18nProvider>,
);
const buttons = (html: string) => [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map(m => m[1]);

describe('a link’s actions', () => {
  it('offers Send first on a device that can share, then the address and the paper', () => {
    expect(buttons(draw(address, true))).toEqual(['Send', 'Copy the address', 'Paper with a code']);
  });

  it('makes copying the address the first action where the device cannot share', () => {
    const html = draw(address, false);
    expect(buttons(html)).toEqual(['Copy the address', 'Paper with a code']);
    expect(html).toMatch(/<button[^>]*bg-brand-600[^>]*>Copy the address/);
  });

  it('shows the address itself only when it could not be copied', () => {
    expect(draw(address, false)).not.toContain(address.url);
    expect(draw(address, false, true)).toContain(address.url);
  });

  it('says so of a link whose address was not kept, and offers nothing that would not work', () => {
    const html = draw('not_kept', true);
    expect(buttons(html)).toEqual([]);
    expect(html).toContain('was shown once and was not kept. Make a new one.');
  });
});
