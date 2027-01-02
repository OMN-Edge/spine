import { beforeEach, describe, expect, it, vi } from 'vitest';

const made: Array<{ langs: string[]; recognize: ReturnType<typeof vi.fn>; terminate: ReturnType<typeof vi.fn> }> = [];
let script: Array<'ok' | 'crash' | 'no start' | Promise<void>> = [];
vi.mock('tesseract.js', () => ({
  createWorker: vi.fn(async (langs: string[]) => {
    if (script[0] === 'no start') { script.shift(); throw new Error('could not start'); }
    const w = { langs, terminate: vi.fn(async () => {}), recognize: vi.fn(async () => {
      const step = script.shift() ?? 'ok';
      if (step === 'crash') throw new Error('RuntimeError: Out of bounds memory access');
      if (step instanceof Promise) await step;
      return { data: { tsv: '5\t1\t1\t1\t1\t1\t10\t10\t50\t20\t95\tExemplu' } };
    }) };
    made.push(w);
    return w;
  }),
}));
vi.mock('../shims/fs', () => ({ default: { readFileSync: () => new Uint8Array(4) } }));

describe('the text reader on the device', () => {
  let ocrPage: typeof import('./ocr').ocrPage;
  beforeEach(async () => { vi.resetModules(); made.length = 0; script = []; ({ ocrPage } = await import('./ocr')); });
  const text = async (langs = 'ron+eng') => JSON.stringify(await ocrPage('/p.png', 1, langs));

  it('reads a page again with a fresh engine when one crashes, and no later page with the one that crashed', async () => {
    script = ['ok', 'crash'];
    await text();
    expect(await text()).toContain('Exemplu');
    await text();
    expect(made.map(w => [w.recognize.mock.calls.length, w.terminate.mock.calls.length])).toEqual([[2, 1], [2, 0]]);
  });

  it('starts another after one that could not start, and says why when that fails too', async () => {
    script = ['no start'];
    expect(await text()).toContain('Exemplu');
    script = ['crash', 'crash'];
    await expect(text()).rejects.toThrow('Out of bounds');
    expect(await text()).toContain('Exemplu');
  });

  it('ends an engine only when the pages it is reading have settled', async () => {
    let finish = () => {};
    script = [new Promise<void>(r => { finish = r; })];
    const slow = text('ron');
    await vi.waitFor(() => expect(made[0]?.recognize).toHaveBeenCalled());
    await text('deu');
    expect(made[0]!.terminate).not.toHaveBeenCalled();
    finish();
    expect(await slow).toContain('Exemplu');
    await vi.waitFor(() => expect(made[0]!.terminate).toHaveBeenCalledOnce());
  });
});
