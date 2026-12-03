import { getStore } from '../store/index.js';
import { believablePageSize } from '../geometry.js';
import { getPageImageDimensions } from './image-size.js';
import { describeError } from '../failure.js';
import { logger } from '../logger.js';

/**
 * Pages whose stored size cannot be a page's (`believablePageSize`: every PDF page read while its JPEG was measured as a PNG) are measured
 * again from their pictures and saved, once, when they are next handed out: an upload's layout, a document. Returns the pages with the sizes
 * they now have. A picture that cannot be measured (not on this device yet, or gone) leaves its row as it is, for the next time, and the
 * screens lay such a page out as A4.
 */
export async function repairPageSizes<T extends { id: string; image_width: number; image_height: number }>(userId: string, pages: T[]): Promise<T[]> {
  const wrong = pages.filter(p => !believablePageSize(p.image_width, p.image_height));
  if (wrong.length === 0) return pages;
  const store = getStore();
  const measured = new Map<string, { width: number; height: number }>();
  for (const page of wrong) {
    try {
      const imagePath = await store.pages.findImagePathFor(userId, page.id);
      if (!imagePath) continue;
      const size = getPageImageDimensions(imagePath);
      // An odd picture that is truly that shape is left alone: nothing was placed by a wrong size.
      if (size.width !== page.image_width || size.height !== page.image_height) measured.set(page.id, size);
    } catch (err) {
      logger.warn('a page picture could not be measured again', { pageId: page.id, error: describeError(err) });
    }
  }
  if (measured.size === 0) return pages;
  await store.transaction(async tx => {
    for (const [id, size] of measured) await tx.pages.remeasure(userId, id, size);
  });
  logger.info('page sizes were measured again', { pages: measured.size });
  return pages.map(p => { const size = measured.get(p.id); return size ? { ...p, image_width: size.width, image_height: size.height } : p; });
}
