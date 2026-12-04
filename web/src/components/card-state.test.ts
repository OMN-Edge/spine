import { describe, expect, it } from 'vitest';
import { withBeside } from './card-state';

/** The owner's finding: the assistant's buttons were gone once the app had written to the conversation, which reads it again from what is stored. */
describe('a conversation read again', () => {
  const said = (content: string, role = 'assistant') => ({ role, content });
  it('has the cards its answers came with, and what the app added since', () => {
    const turns = withBeside([said('Sort it', 'user'), said('I can: confirm.'), said('The analysis is finished.')], [{ content: 'I can: confirm.', proposals: ['card'] }]);
    expect(turns).toEqual([said('Sort it', 'user'), { ...said('I can: confirm.'), proposals: ['card'] }, said('The analysis is finished.')]);
  });

  it('gives each card to one answer where two have the same words, the newest first', () => {
    const turns = withBeside([said('Ready.'), said('Ready.'), said('Ready.')], [{ content: 'Ready.', proposals: ['one'] }, { content: 'Ready.', proposals: ['two'] }, { content: 'gone', proposals: ['x'] }]);
    expect(turns.map(x => (x as { proposals?: string[] }).proposals)).toEqual([undefined, ['one'], ['two']]);
  });
});
