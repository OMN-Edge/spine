import { describe, expect, it, vi } from 'vitest';
import { forgetOldCarried } from './demo-carry';

/** The start of any page looks at what was kept from the demo, so a day-old copy goes even for a visitor who never signs in. */
describe('files kept from the demo, at the start of a page', () => {
  it('are looked at (which deletes a copy older than a day) where the browser holds the demo’s store', async () => {
    const look = vi.fn(async () => null);
    await forgetOldCarried({ databases: async () => [{ name: 'spine-demo', version: 1 }] }, look);
    expect(look).toHaveBeenCalledTimes(1);
  });

  it('open nothing in a browser that never kept any', async () => {
    const look = vi.fn(async () => null);
    await forgetOldCarried({ databases: async () => [{ name: 'something-else', version: 1 }] }, look);
    expect(look).not.toHaveBeenCalled();
  });

  it('are looked at where the browser cannot list its stores, and a store that cannot be read stops nothing', async () => {
    const look = vi.fn(async () => { throw new Error('blocked'); });
    await expect(forgetOldCarried({} as Pick<IDBFactory, 'databases'>, look)).resolves.toBeUndefined();
    expect(look).toHaveBeenCalledTimes(1);
  });
});
