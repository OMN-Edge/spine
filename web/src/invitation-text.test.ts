import { describe, expect, it } from 'vitest';
import { invitationText, inviterName } from './invitation-text';

const t = (english: string, values: Record<string, string> = {}) => english.replace(/\{(\w+)\}/g, (_, k: string) => values[k] ?? `{${k}}`);

describe('what an invitation says it is', () => {
  it('names the person and who invites, where the invitation carries the names', () => {
    expect(invitationText(t, 'viewer', inviterName('Ioana Exemplu', 'ioana@example.com', 'Someone'), 'Gheorghe Exemplu'))
      .toBe('Ioana Exemplu (ioana@example.com) invites you to read Gheorghe Exemplu’s records. You will not be able to change them.');
    expect(invitationText(t, 'guardian', inviterName('Ioana Exemplu', null, 'Someone'), 'Matei Exemplu'))
      .toBe('Ioana Exemplu invites you to look after Matei Exemplu’s records. You will be able to read and change them.');
  });

  it('says "their own records" where the person is the one who invites', () => {
    expect(invitationText(t, 'viewer', 'Ioana Exemplu', 'Ioana Exemplu', true)).toBe('Ioana Exemplu invites you to read their own records. You will not be able to change them.');
  });

  it('says what it can of an invitation that carries no names', () => {
    expect(invitationText(t, 'viewer', inviterName(null, 'ioana@example.com', 'Someone'), '')).toBe('ioana@example.com invites you to read the records of someone they care for. You will not be able to change them.');
    expect(inviterName(null, null, 'Someone')).toBe('Someone');
  });
});
