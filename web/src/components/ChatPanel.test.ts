import { describe, expect, it } from 'vitest';
import { isField } from '@omn-edge/chat-kit';
import { saysThePage } from './spine-chat';

/** On a phone the assistant's button steps aside while a field of the page is written in (T-57): which focus counts. */
const el = (tagName: string, type?: string, inPanel = false) => ({ tagName, type, closest: (s: string) => (s === 'aside' && inPanel ? {} : null) });

describe('a field being written in', () => {
  it('is a text box, a text area or a date, not a tick, a button or the panel’s own box', () => {
    expect(isField(el('TEXTAREA') as never)).toBe(true);
    expect(isField(el('INPUT', 'text') as never)).toBe(true);
    expect(isField(el('INPUT', 'date') as never)).toBe(true);
    expect(isField(el('INPUT', 'checkbox') as never)).toBe(false);
    expect(isField(el('BUTTON') as never)).toBe(false);
    expect(isField(el('TEXTAREA', undefined, true) as never)).toBe(false);
    expect(isField(null)).toBe(false);
  });
});

describe('the page named in the panel’s head', () => {
  it('is named where the assistant is, and not under a doctor’s name, support or the list, where it read as that person looking at the records', () => {
    expect(saysThePage('chat')).toBe(true);
    for (const view of ['doctor', 'support', 'write', 'history', 'ask', 'clinic']) expect(saysThePage(view), view).toBe(false);
  });
});
