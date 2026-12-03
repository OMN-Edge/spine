import type { FileStops } from 'spine-core/work';
import type { Freshness } from '../core/persist';

/**
 * The highest vault sequence this device has seen for a profile (SECURITY.md S-43), when its records were last written, and marks of the keys it has had
 * (S-107). They say how far the vault had got, not what is in it. It is not cleared at sign-out, since remembering across sign-ins is what it is for; a profile that is erased and
 * made again has a new id, so it starts from none. Best effort like the sealed copy: no storage, no mark, no check.
 */
const DATABASE = 'spine-freshness';
const MARKS = 'marks';

const settle = <T>(request: IDBRequest<T>): Promise<T> => new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });

async function marks(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return null;
  try {
    return await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open(DATABASE, 1);
      open.onupgradeneeded = () => { open.result.createObjectStore(MARKS); };
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
      open.onblocked = () => reject(new Error('the storage is in use by an older version of the page'));
    });
  } catch (err) {
    console.debug('[core] no mark of how far the vault had got:', (err as Error)?.message ?? String(err));
    return null;
  }
}

export async function openFreshness(profileId: string): Promise<Freshness | null> {
  const db = await marks();
  if (!db) return null;
  const read = (key: string) => settle(db.transaction(MARKS, 'readonly').objectStore(MARKS).get(key)) as Promise<unknown>;
  const write = async (key: string, value: unknown) => { await settle(db.transaction(MARKS, 'readwrite').objectStore(MARKS).put(value, key)); };
  return {
    get: async () => { const found = await read(profileId); return typeof found === 'number' ? found : 0; },
    set: seq => write(profileId, seq),
    newest: async () => { const found = await read(`${profileId}/newest`); return typeof found === 'string' ? found : ''; },
    setNewest: stamp => write(`${profileId}/newest`, stamp),
  };
}

/** How many times this device stopped while it was opening an upload's file (SECURITY.md S-128): an upload's id and a number, gone when the file has been opened. */
export async function openStops(): Promise<FileStops | null> {
  const db = await marks();
  if (!db) return null;
  const key = (id: string) => `stops/${id}`;
  const count = async (id: string) => Number(await settle(db.transaction(MARKS, 'readonly').objectStore(MARKS).get(key(id)))) || 0;
  return {
    count,
    begun: async id => { const n = await count(id); await settle(db.transaction(MARKS, 'readwrite').objectStore(MARKS).put(n + 1, key(id))); },
    ended: async id => { await settle(db.transaction(MARKS, 'readwrite').objectStore(MARKS).delete(key(id))); },
  };
}

/** The keys seen, oldest first, after this one is seen too, and whether it is one that another replaced. `expected`: it is the key again, as after a restore. */
export function keysAfter(seen: string[], mark: string, expected = false): { seen: string[]; old: boolean } {
  const at = seen.indexOf(mark);
  if (at < 0) return { seen: [...seen, mark], old: false };
  return expected ? { seen: seen.slice(0, at + 1), old: false } : { seen, old: at < seen.length - 1 };
}

/** Notes a mark of a profile's key (`VaultSession.keyMark`); true if this device has seen that key replaced (S-107). Best effort: no storage, no check. */
export async function sawKey(profileId: string, mark: string, expected = false): Promise<boolean> {
  const db = await marks();
  if (!db) return false;
  try {
    // One transaction, so two tabs do not lose each other's.
    const store = db.transaction(MARKS, 'readwrite').objectStore(MARKS);
    const found = await new Promise<{ seen: string[]; old: boolean }>((resolve, reject) => {
      const read = store.get(`${profileId}/keys`);
      read.onerror = () => reject(read.error);
      read.onsuccess = () => { const next = keysAfter(Array.isArray(read.result) ? read.result as string[] : [], mark, expected); store.put(next.seen, `${profileId}/keys`); resolve(next); };
    });
    return found.old;
  } catch { return false; } finally { db.close(); }
}
