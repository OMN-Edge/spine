import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, path } from './api';

/** Every value put in an address is encoded, so an id or a name is only ever the part it stands for, never another route or a part of the query. */
describe('the addresses the app asks', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('encode each value put in them, and nothing else', () => {
    expect(path`/api/doctors/${'a/../b?c=1&d'}/merge`).toBe('/api/doctors/a%2F..%2Fb%3Fc%3D1%26d/merge');
    expect(path`/api/translations/terms?lang=${'ro'}`).toBe('/api/translations/terms?lang=ro');
    expect(path`/api/tags/${12}`).toBe('/api/tags/12');
  });

  it('send a value that was put in raw before encoded too', async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => { asked.push(url); return Response.json({ doc: 'x', version: '1', markdown: '' }); }));
    await api.legal('terms/../../admin' as never);
    expect(asked).toEqual(['/api/legal/terms%2F..%2F..%2Fadmin']);
  });
});
