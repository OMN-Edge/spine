import { describe, expect, it } from 'vitest';
import { savePicture, type PictureTools } from './share-link';

/** Saving the lock-screen picture: with the photos on a phone, where a wallpaper is chosen from, and as a download elsewhere. */
const file = new File(['x'], 'card.png', { type: 'image/png' });
const run = async (over: Partial<PictureTools>) => {
  const did: string[] = [];
  const saved = await savePicture(file, { phone: true, canShare: () => true, share: async () => { did.push('sheet'); }, download: () => { did.push('download'); }, ...over });
  return { saved, did };
};
const refuse = (name: string) => async () => { throw Object.assign(new Error(name), { name }); };

describe('saving a picture', () => {
  it('opens the phone’s own sheet, and downloads where there is none', async () => {
    expect(await run({})).toEqual({ saved: true, did: ['sheet'] });
    expect(await run({ phone: false })).toEqual({ saved: true, did: ['download'] });
    expect(await run({ canShare: () => false })).toEqual({ saved: true, did: ['download'] });
  });

  it('counts a closed sheet as not saved, and downloads where the sheet would not open', async () => {
    expect(await run({ share: refuse('AbortError') })).toEqual({ saved: false, did: [] });
    expect(await run({ share: refuse('NotAllowedError') })).toEqual({ saved: true, did: ['download'] });
  });
});
