import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';

/** The page a reminder's stop link opens: a link that carries nothing never says the mails stopped, and says where the same switch is. */
Object.assign(globalThis, {
  document: { documentElement: { getAttribute: () => null } },
  window: { matchMedia: () => ({ matches: false }), location: { hash: '', pathname: '/unsubscribe', search: '', origin: 'https://spine.example' }, history: { replaceState: () => undefined } },
});
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ');

describe('the page that stops the occasional mails', () => {
  it('says a link cut short changed nothing, and points at the account page’s switch', async () => {
    const { default: Unsubscribe } = await import('./Unsubscribe');
    const html = renderToStaticMarkup(<MemoryRouter><Unsubscribe /></MemoryRouter>);
    const page = text(html);
    expect(page).toContain('This link is incomplete, so nothing was changed.');
    expect(page).toContain('Notes from Spine');
    expect(html).toContain('href="/account"');
    expect(page).not.toContain('Done.');
    expect(page).not.toContain('Stop the emails');
  });
});
