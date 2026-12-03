/**
 * What someone let in to read a person's records (a `viewer` grant) may ask of the device's routes besides reading: asking the assistant, the
 * guide's own marks, a search that is a question. Anything else would change records the vault will not take from them, so it is answered
 * with one sentence instead of a change that is lost on the next load. Share links are not among them: a link's record lives in the person's
 * records, so one made by a reader could be seen and ended by nobody (not the reader after a reload, not the owner).
 */
const READER_MAY = [/^\/api\/chat(\/|$)/, /^\/api\/guide\//, /^\/api\/episodes\/search$/];

export const READ_ONLY_REFUSAL = 'You can read these records, not change them.';

export function readerMay(method: string, url: string): boolean {
  if (method === 'GET' || method === 'HEAD') return true;
  const path = url.split('?')[0];
  return READER_MAY.some(r => r.test(path));
}
