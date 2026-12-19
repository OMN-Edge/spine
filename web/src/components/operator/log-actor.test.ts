import { describe, expect, it } from 'vitest';
import { logActor } from './log-actor';

const t = (s: string) => s;

describe('who a line of the operator log names', () => {
  it('names the account, the command line, or an erased account', () => {
    expect(logActor({ actor: 'Ana Exemplu', detail: null }, t)).toBe('Ana Exemplu');
    expect(logActor({ actor: null, detail: { by: 'command line' } }, t)).toBe('The command line');
    expect(logActor({ actor: null, detail: null }, t)).toBe('An erased account');
  });
});
