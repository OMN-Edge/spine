import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** Buying: the payment page opens over the app's, and what it says there decides where the person is next. */
const seen = vi.hoisted(() => ({ asked: [] as unknown[], changed: 0, refuse: null as unknown, loaded: [] as string[], opened: [] as { url: string; onDone: (back: string) => void; onLeft: () => void }[], went: [] as string[] }));
vi.mock('@omn-edge/onorat-client/checkout', () => ({ openCheckout: (url: string, on: { onDone: (back: string) => void; onLeft: () => void }) => { seen.opened.push({ url, ...on }); return { close: () => undefined }; } }));
vi.mock('react-router-dom', async original => ({ ...(await original<typeof import('react-router-dom')>()), useNavigate: () => (to: string) => { seen.went.push(to); } }));
vi.mock('./api', async original => { const real = await original<typeof import('./api')>(); return { ...real, api: { ...real.api, billing: { ...real.api.billing, checkout: async () => ({ url: 'https://billing.example/pay/1' }), get: async (what: unknown) => { seen.asked.push(what); if (seen.refuse) throw seen.refuse; return { enabled: true }; } } } }; });
vi.mock('./billing', async original => ({ ...(await original<typeof import('./billing')>()), planChanged: () => { seen.changed++; } }));
Object.assign(globalThis, { window: { location: { assign: (to: string) => { seen.loaded.push(to); } } } });
const { ApiError } = await import('./api');
const { pathOf, useCheckout } = await import('./checkout');

let buy: ReturnType<typeof useCheckout>['buy'];
function Buyer() { buy = useCheckout().buy; return null; }

beforeEach(() => { seen.opened.length = 0; seen.went.length = 0; seen.asked.length = 0; seen.loaded.length = 0; seen.changed = 0; seen.refuse = null; renderToStaticMarkup(<Buyer />); });

describe('buying', () => {
  it('opens the payment page over the app, and goes nowhere by itself', async () => {
    await buy({ plan: 'premium', interval: 'year' });
    expect(seen.opened.map(o => o.url)).toEqual(['https://billing.example/pay/1']);
    expect(seen.went).toEqual([]);
  });

  it('once paid, goes on inside the app, so the records stay open, to the page that says what was bought', async () => {
    await buy({ plan: 'premium', interval: 'year' });
    seen.opened[0]!.onDone('https://spine.example/checkout/done?onorat=done&bought=premium');
    expect(seen.went).toEqual(['/checkout/done?onorat=done&bought=premium']);
    await vi.waitFor(() => expect(seen.asked).toHaveLength(1));
    expect(seen.loaded).toEqual([]);
  });

  it('once paid, with the session ended meanwhile, loads that page anew, which asks to sign in', async () => {
    seen.refuse = new ApiError('sign in', 401);
    await buy({ plan: 'premium', interval: 'year' });
    seen.opened[0]!.onDone('https://spine.example/checkout/done?onorat=done&bought=premium');
    await vi.waitFor(() => expect(seen.loaded).toEqual(['/checkout/done?onorat=done&bought=premium']));
  });

  it('closed, stays where it was, and asks whether it was paid before that, so nothing is offered twice', async () => {
    await buy({ addon: 'page_topup' });
    seen.opened[0]!.onLeft();
    await vi.waitFor(() => expect(seen.changed).toBe(1));
    expect(seen.asked).toEqual([{ paid: true }]);
    expect(seen.went).toEqual([]);
  });

  it('takes only the path of the address it is given', () => {
    expect(pathOf('https://elsewhere.example/checkout/done?onorat=done')).toBe('/checkout/done?onorat=done');
  });
});
