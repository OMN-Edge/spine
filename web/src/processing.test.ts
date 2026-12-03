import { describe, expect, it } from 'vitest';
import { awaitsReading, couldNotBeRead, documentIsReady, readingOutcome, UNREAD_REASON, unreadReason, uploadIsProcessing } from './processing';

/** A document being processed is not offered to be opened (the owner's request). */
describe('when a document can be opened', () => {
  it('is not while its upload is pending or processing, its documents are being read, or it waits for the reading service', () => {
    for (const job of [{ status: 'pending' }, { status: 'processing' }, { status: 'done', reading: true }, { status: 'done', waiting: { retry_at: 'later' } }]) {
      expect(uploadIsProcessing(job)).toBe(true);
      expect(documentIsReady({}, job)).toBe(false);
    }
  });

  it('is not for a document that has not been read yet, even in a finished upload (it waits for the grouping to be confirmed)', () => {
    expect(documentIsReady({ needs_reading: true }, { status: 'done' })).toBe(false);
    expect(documentIsReady({ needs_reading: 1 }, { status: 'done' })).toBe(false);
  });

  it('is for a read document of a finished upload', () => {
    expect(documentIsReady({ needs_reading: false }, { status: 'done' })).toBe(true);
    expect(documentIsReady({}, { status: 'done', reading: false })).toBe(true);
  });

  it('is not held for a failed upload, which has nothing being processed', () => {
    expect(uploadIsProcessing({ status: 'error' })).toBe(false);
  });
});

/** A document the model was asked about and gave nothing for is not one that waits to be read: nothing reads it until the owner asks. */
describe('a document that could not be read', () => {
  it('is told from one that waits to be read by the reason it carries, and neither can be opened', () => {
    const waits = { needs_reading: 1 };
    const failed = { needs_reading: 1, read_failure: 'runaway' as const };
    expect([awaitsReading(waits), couldNotBeRead(waits)]).toEqual([true, false]);
    expect([awaitsReading(failed), couldNotBeRead(failed)]).toEqual([false, true]);
    expect(documentIsReady(failed, { status: 'done' })).toBe(false);
    // A read document is neither, whatever was left on it.
    const read = { needs_reading: 0, read_failure: 'runaway' as const };
    expect([awaitsReading(read), couldNotBeRead(read)]).toEqual([false, false]);
    expect([awaitsReading({}), couldNotBeRead({})]).toEqual([false, false]);
  });

  it('is not counted among the documents a confirmed grouping says were read', () => {
    const read = { needs_reading: 0 };
    const failed = { needs_reading: 1, read_failure: 'unreadable' as const };
    expect(readingOutcome([read, read])).toBe('read');
    // The page said "The documents were read and are in your timeline" over a card that said "Could not be read".
    expect(readingOutcome([failed, read])).toBe('partly');
    expect(readingOutcome([failed, failed])).toBe('unread');
    // A document set aside (every page hidden) was not asked about: it changes nothing.
    expect(readingOutcome([read, { needs_reading: 1 }])).toBe('read');
    expect(readingOutcome([failed, { needs_reading: 1 }])).toBe('unread');
  });

  it('says why in one of two sentences: declined, or anything else, and anything else when the documents differ', () => {
    const failed = (read_failure: 'runaway' | 'refused' | 'unreadable') => ({ needs_reading: true, read_failure });
    expect(unreadReason([failed('refused'), failed('refused')])).toBe('refused');
    expect(unreadReason([failed('runaway')])).toBe('other');
    expect(unreadReason([failed('unreadable')])).toBe('other');
    expect(unreadReason([failed('runaway'), failed('refused')])).toBe('other');
    // Only the documents that could not be read are asked: one that waits, or was read, says nothing of the reason.
    expect(unreadReason([failed('refused'), { needs_reading: true }, { needs_reading: false, read_failure: 'runaway' }])).toBe('refused');
    expect(unreadReason([])).toBe('other');
  });

  // A long document is read in parts. The screen once told its owner to split it, which is not theirs to do: a document is as long as it is.
  it('never says a document is too long, nor asks for it to be split', () => {
    expect(Object.keys(UNREAD_REASON).sort()).toEqual(['other', 'refused']);
    for (const sentence of Object.values(UNREAD_REASON)) expect(String(sentence)).not.toMatch(/too long|split/i);
    // A reason a device stored before (or one this screen does not know) is said as the general one.
    expect(unreadReason([{ needs_reading: true, read_failure: 'long' as never }])).toBe('other');
  });
});
