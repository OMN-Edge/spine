import { describe, expect, it } from 'vitest';
import { readerMay } from './read-only';

describe('readerMay', () => {
  it('reads, asks the assistant and searches', () => {
    expect(readerMay('GET', '/api/documents?limit=20')).toBe(true);
    expect(readerMay('POST', '/api/chat')).toBe(true);
    expect(readerMay('POST', '/api/chat/conversations/c1/read')).toBe(true);
    expect(readerMay('POST', '/api/episodes/search')).toBe(true);
  });

  it('changes nothing of the records, and makes no share link', () => {
    for (const [method, url] of [['POST', '/api/source-files/upload'], ['PATCH', '/api/documents/d1'], ['DELETE', '/api/tags/t1'], ['PUT', '/api/emergency'], ['POST', '/api/share-links/prepare'], ['POST', '/api/episodes'], ['POST', '/api/chatty']]) {
      expect(readerMay(method, url)).toBe(false);
    }
  });
});
