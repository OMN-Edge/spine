import { describe, expect, it } from 'vitest';
import { oneAtATime } from './one-at-a-time';
import workerSource from './core.worker.ts?raw';

/** A promise and the hand that ends it, for ending a reading when the test says. */
const later = <T>() => { let end!: (v: T) => void; const p = new Promise<T>(r => { end = r; }); return { p, end }; };

describe('the list of people, changed one change at a time', () => {
  // The order the delayed app check caught: the list is read again (the vault has only Jane), Child is added, Child's page opens, and the
  // reading ends, listing Jane alone: Child's page found nobody and went back to the list.
  it('a reading that started before a person was added does not put back the list without them', async () => {
    const vault = ['Jane'];
    let list = ['Jane'];
    const change = oneAtATime();
    const listed = later<string[]>();
    const reading = change(async () => { list = await listed.p; });
    const adding = change(async () => { vault.push('Child'); list = [...list, 'Child']; });
    listed.end([...vault.filter(n => n !== 'Child')]);
    await Promise.all([reading, adding]);
    expect(list).toEqual(['Jane', 'Child']);
  });

  it('a reading asked for after an addition starts once it has ended, and one that fails does not stop the next', async () => {
    const order: string[] = [];
    const change = oneAtATime();
    const failing = change(async () => { order.push('first'); throw new Error('vault unreachable'); });
    const next = change(async () => { order.push('second'); return 2; });
    await expect(failing).rejects.toThrow('vault unreachable');
    expect(await next).toBe(2);
    expect(order).toEqual(['first', 'second']);
  });

  it("the core adds a person and drops empty records through the same queue as its readings", () => {
    expect(workerSource).toMatch(/return changePeople\(rereadPeople\)/);
    expect(workerSource).toMatch(/await changePeople\(async \(\) => \{[\s\S]{0,80}session\.createProfile\(name, extra\)/);
    expect(workerSource.match(/session\.createProfile\(name, extra\)/g)).toHaveLength(1);
    expect(workerSource).toMatch(/await changePeople\(async \(\) => \{\s*await session\?\.removeProfile\(dropped\)/);
  });
});
