import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { afterReturn, openProviderPage } from './billing';
import { ReturnedView } from './pages/BillingReturned';

afterEach(() => vi.unstubAllGlobals());

describe('the payment provider’s own pages in a tab of their own', () => {
  it('opens the tab in the click, takes away its way back, and points it at the page once the address is known', async () => {
    const tab = { opener: {} as unknown, location: { href: 'about:blank' }, close: vi.fn() };
    const open = vi.fn(() => tab);
    const assign = vi.fn();
    vi.stubGlobal('window', { open, location: { assign } });
    let give!: (v: { url: string }) => void;
    const going = openProviderPage(() => new Promise(r => { give = r; }));
    // Before any wait: a tab opened after one is blocked.
    expect(open).toHaveBeenCalledWith('about:blank', '_blank');
    expect(tab.opener).toBeNull();
    give({ url: 'https://billing.stripe.com/p/session/x' });
    await going;
    expect(tab.location.href).toBe('https://billing.stripe.com/p/session/x');
    expect(assign).not.toHaveBeenCalled();
  });
  it('goes there in this tab where the browser opens none, and closes the tab when the address cannot be had', async () => {
    const assign = vi.fn();
    vi.stubGlobal('window', { open: () => null, location: { assign } });
    await openProviderPage(async () => ({ url: 'https://billing.stripe.com/p/session/y' }));
    expect(assign).toHaveBeenCalledWith('https://billing.stripe.com/p/session/y');
    const tab = { opener: {}, location: { href: '' }, close: vi.fn() };
    vi.stubGlobal('window', { open: () => tab, location: { assign } });
    await expect(openProviderPage(async () => { throw new Error('down'); })).rejects.toThrow('down');
    expect(tab.close).toHaveBeenCalled();
  });
  it('comes back to a note when another tab has Spine open, and to the account when none does', () => {
    expect(afterReturn(true)).toBe('note');
    expect(afterReturn(false)).toBe('account');
    expect(renderToStaticMarkup(<ReturnedView />)).toContain('You can close this tab.');
  });
});
