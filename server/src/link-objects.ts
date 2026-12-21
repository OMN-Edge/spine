import { getAccountsStore } from 'spine-core/store/index.js';
import { keepObjectCopy, readObjectList } from './shared-files.js';
import { readObject } from './vault-files.js';

/**
 * Before the owner's device removes a file from the vault (a page turned, read again, or deleted), its sealed bytes are kept with each live link that
 * lists it, as it was listed: a link has what it had until its copy is sent again, and one that is not sent again (SECURITY.md S-88) keeps it, as when
 * its pages were copies of its own (S-160). The bytes stay sealed under the object's key, which only the link's copy carries.
 */
export async function keepForLinks(userId: string, objectId: string, digest: string): Promise<number> {
  const store = getAccountsStore();
  let bytes: Buffer | null | undefined;
  let kept = 0;
  for (const shareId of await store.shared.liveIds(userId, new Date().toISOString())) {
    const listed = (await readObjectList(shareId)).find(o => o.id === objectId);
    if (!listed || listed.digest !== digest) continue;
    if (bytes === undefined) bytes = await readObject(userId, objectId);
    if (!bytes) return kept;
    await keepObjectCopy(shareId, objectId, bytes);
    kept++;
  }
  return kept;
}
