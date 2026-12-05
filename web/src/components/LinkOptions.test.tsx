import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import LinkOptions from './LinkOptions';

const text = (node: JSX.Element) => renderToStaticMarkup(node).replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/\s+/g, ' ');
const none = { scans: false, keep: false, ask: false, approval: false };

/** What a link allows, where it is made and where it is changed (the review of 2026-12-06: two copies, one saying what each box means and one not). */
describe('what a link allows', () => {
  it('offers questions only where the assistant is on, where a link is made as where it is changed (making one always offered them)', () => {
    expect(text(<LinkOptions value={none} onChange={() => undefined} chatEnabled={false} />)).not.toContain('They can ask questions about it');
    expect(text(<LinkOptions value={none} onChange={() => undefined} chatEnabled />)).toContain('They can ask questions about it');
  });

  it('says under each ticked box what it means, also where a link is changed (those were bare boxes)', () => {
    const ticked = text(<LinkOptions value={{ scans: true, keep: true, ask: true, approval: true }} onChange={() => undefined} chatEnabled disabled previous={{ approval: true }} />);
    expect(ticked).toContain('A scan shows everything on the page');
    expect(ticked).toContain('which outlives the link');
    expect(ticked).toContain('to the model provider');
    expect(ticked).toContain('Only the browser you approve can read it');
    expect(text(<LinkOptions value={none} onChange={() => undefined} chatEnabled />)).not.toContain('A scan shows everything on the page');
  });

  it('offers keeping the pages only with the scans, and warns that turning approval on asks everyone again', () => {
    expect(text(<LinkOptions value={none} onChange={() => undefined} chatEnabled />)).not.toContain('They can download the pages');
    const turnedOn = { ...none, approval: true };
    expect(text(<LinkOptions value={turnedOn} onChange={() => undefined} chatEnabled previous={{ approval: false }} />)).toContain('Everyone approved so far will have to ask again.');
    expect(text(<LinkOptions value={turnedOn} onChange={() => undefined} chatEnabled previous={{ approval: true }} />)).not.toContain('Everyone approved so far');
    expect(text(<LinkOptions value={turnedOn} onChange={() => undefined} chatEnabled />)).not.toContain('Everyone approved so far');
  });
});
