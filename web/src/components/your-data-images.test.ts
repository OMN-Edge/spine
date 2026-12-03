import { describe, expect, it } from 'vitest';
import { imagesLine } from './YourData';

/** "Where your records go" says of page images what this instance can really send. */
describe('the account page’s line about page images', () => {
  const caps = (mode: string, ocr: boolean, enabled: boolean) => ({ reading: { mode, ocr, images: mode === 'hybrid' || mode === 'multimodal' }, aiReading: { enabled } });

  it('says nothing is sent only where sending images is switched off', () => {
    expect(imagesLine(caps('text', false, false))).toMatch(/not sent anywhere: they are not read/);
    expect(imagesLine(caps('ocr', true, false))).toMatch(/not sent anywhere: they are not read/);
  });

  it('says a photo and a page read with AI are sent where uploads are read without images but the switch is on', () => {
    for (const line of [imagesLine(caps('text', false, true)), imagesLine(caps('ocr', true, true))]) {
      expect(line).toMatch(/A photo you add, and a page you ask to have read with AI, is sent as an image/);
      expect(line).not.toMatch(/they are not read/);
    }
  });

  it('keeps the sentence of each way of reading that sends images', () => {
    expect(imagesLine(caps('multimodal', false, true))).toMatch(/^Every page/);
    expect(imagesLine(caps('hybrid', true, true))).toMatch(/local OCR first/);
    expect(imagesLine(caps('hybrid', false, true))).toMatch(/only a model can read it/);
  });
});
