import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { I18nProvider } from '../i18n';
import type { AdminCode } from '../api';
import { CodesPanel } from './AdminCodes';

/** The Codes page of the admin, drawn: the form for a new code, and each code with what it is for, how often it was used, until when, and whether it is on. */
const code = (over: Partial<AdminCode> = {}): AdminCode => ({ id: 'promo_1', code: 'SPRING30', percentOff: 30, duration: 'once', months: null, products: null, firstTimeOnly: true, maxRedemptions: 30, timesRedeemed: 12, expiresAt: '2099-03-31T23:59:59.000Z', active: true, ...over });
const draw = (codes: AdminCode[] | null, failed = '', canChange = true) => renderToStaticMarkup(<I18nProvider><CodesPanel codes={codes} products={['essential', 'premium', 'family', 'page_topup']} failed={failed} canChange={canChange} onMade={() => undefined} onOff={async () => undefined} onEnd={async () => 0} /></I18nProvider>);
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ');

describe('the codes page', () => {
  it('has the form for a new code, with a box for each thing sold and a first-purchase switch on by default', () => {
    const html = draw([]);
    for (const id of ['code-text', 'code-pct', 'code-for', 'code-until', 'code-max', 'code-p-essential', 'code-p-premium', 'code-p-family', 'code-p-page_topup']) expect(html).toContain(`id="${id}"`);
    expect(html).toMatch(/id="code-first"[^>]*checked=""/);
    expect(text(html)).toContain('No codes yet.');
  });

  it('says the last day and the number of uses may be left empty, and takes the day in Spine’s box, which a phone keeps inside the form', () => {
    const html = draw([]);
    expect(text(html)).toContain('The last day and the number of uses are optional: left empty, the code has no limit.');
    expect(html).toMatch(/<input[^>]*id="code-until"[^>]*placeholder="no end"/);
    expect(html).toMatch(/<input[^>]*id="code-max"[^>]*placeholder="no limit"/);
    // The phone's own date box is wider than its column on an iPhone: it is only laid over the calendar button.
    expect(html).not.toMatch(/<input[^>]*id="code-until"[^>]*type="date"/);
  });

  it('lists each code with what it is for, how often it was used, until when, and its state, and offers to turn off only one that is on', () => {
    const page = text(draw([
      code(), code({ id: 'p2', code: 'FAMILY6', duration: 'repeating', months: 6, products: ['family'], timesRedeemed: 30, firstTimeOnly: false }),
      code({ id: 'p3', code: 'OLD', active: false, maxRedemptions: null, expiresAt: null }), code({ id: 'p4', code: 'PAST', expiresAt: '2020-01-01T00:00:00.000Z' }),
    ]));
    expect(page).toContain('SPRING30 30% First payment 12 of 30');
    expect(page).toContain('FAMILY6 30% 6 months, Family 30 of 30');
    expect(page).toContain('Used up');
    expect(page).toContain('OLD 30% First payment 12 no end');
    expect(page).toContain('Off');
    expect(page).toContain('Ended');
    expect(page.match(/Turn off/g)).toHaveLength(1);
  });

  it('offers to end for the people using it only a code that is free for as long as a plan runs, and that someone used', () => {
    const family = code({ id: 'p5', code: 'FAMILIE', percentOff: 100, duration: 'forever', active: false });
    expect(text(draw([family]))).toContain('End it for everyone using it');
    for (const other of [{ ...family, percentOff: 50 }, { ...family, duration: 'once' as const }, { ...family, timesRedeemed: 0 }]) expect(text(draw([other]))).not.toContain('End it for everyone');
    expect(text(draw([family], '', false))).not.toContain('End it for everyone');
  });

  it('says why the codes could not be read', () => {
    expect(text(draw(null, 'the payment provider could not be reached; try again in a moment'))).toContain('the payment provider could not be reached');
  });

  it('shows the marketing job the codes and neither the form nor Turn off, which are an administrator’s', () => {
    const html = draw([code()], '', false);
    expect(text(html)).toContain('SPRING30');
    expect(html).not.toContain('id="code-text"');
    expect(text(html)).not.toContain('Turn off');
  });
});
