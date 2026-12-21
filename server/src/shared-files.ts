import { objects } from './objects/index.js';
import type { ByteRange } from './objects/types.js';

/**
 * The sealed copies a share is made of, under `shares/<id>/` in the object store: `db` and `blob-<name>` objects, a page image each (a
 * number from a version that numbered them, or a name the owner's device made from what the image is, so a copy sent again keeps the
 * images it already has). The server cannot
 * read them; this module moves bytes. The id is the owner's device's own and reaches the store as part of a key, so it is held to a safe
 * alphabet first.
 */
export const SHARE_ID = /^[A-Za-z0-9_-]{22,64}$/;

const keyOf = (id: string, name: string): string => {
  if (!SHARE_ID.test(id)) throw new Error('invalid share id');
  return `shares/${id}/${name}`;
};

/** A page image's name: what follows `blob-`. */
export const BLOB_NAME = /^[A-Za-z0-9_-]{1,64}$/;
const blobKey = (id: string, name: string): string => {
  if (!BLOB_NAME.test(name)) throw new Error('invalid blob name');
  return keyOf(id, `blob-${name}`);
};

export const writeBundle = (id: string, bytes: Buffer): Promise<void> => objects().put(keyOf(id, 'db'), bytes);
export const writeBlob = (id: string, name: string, bytes: Buffer): Promise<void> => objects().put(blobKey(id, name), bytes);

/** How many bytes a page image holds, without reading it; null when there is none. */
export const blobSize = (id: string, name: string): Promise<number | null> => objects().size(blobKey(id, name));
/** The sealed copy and a page image as streams with their sizes, for reads that do not hold them whole (S-58). */
export const streamBundle = (id: string, range?: ByteRange) => objects().stream(keyOf(id, 'db'), range);
export const streamBlob = (id: string, name: string, range?: ByteRange) => objects().stream(blobKey(id, name), range);
export const removeBlob = (id: string, name: string): Promise<void> => objects().remove(blobKey(id, name));

/** The names of the page images a share holds now. */
export const blobNames = async (id: string): Promise<string[]> => {
  const prefix = keyOf(id, 'blob-');
  return (await objects().list(prefix)).map(key => key.slice(prefix.length)).filter(name => BLOB_NAME.test(name));
};

/** The page images of an earlier publish, when the same share is published again. */
export const removeBlobs = async (id: string): Promise<void> => {
  for (const key of await objects().list(keyOf(id, 'blob-'))) await objects().remove(key);
};

/**
 * The vault objects a link may serve its reader (SECURITY.md S-160): the page images the owner's device named for it, which the link's copy carries the
 * keys of, each with the SHA-256 of its sealed bytes as the vault kept it when it was listed, so an object written again under its id is not served in
 * its place. Kept beside the copy, as a list, and gone with it; nothing else of the vault is reachable through a link.
 */
export interface ListedObject { id: string; digest: string }
export const writeObjectList = (id: string, listed: readonly ListedObject[]): Promise<void> => objects().put(keyOf(id, 'objects'), Buffer.from(JSON.stringify(listed)));
export const readObjectList = async (id: string): Promise<ListedObject[]> => {
  const bytes = await objects().get(keyOf(id, 'objects'));
  if (!bytes) return [];
  const listed = JSON.parse(bytes.toString('utf8')) as unknown;
  return Array.isArray(listed) ? listed.filter((o): o is ListedObject => typeof o?.id === 'string' && typeof o?.digest === 'string') : [];
};

/**
 * A listed object's sealed bytes kept with the link when the owner's device removes it from the vault (a page turned, read again or deleted): the link
 * has what it had until its copy is sent again, and a link that is not sent again (S-88) keeps it. Removed when a new list no longer names it.
 */
const keptObjectKey = (id: string, objectId: string): string => {
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(objectId)) throw new Error('invalid object id');
  return keyOf(id, `obj-${objectId}`);
};
export const keepObjectCopy = (id: string, objectId: string, bytes: Buffer): Promise<void> => objects().put(keptObjectKey(id, objectId), bytes);
export const streamKeptObject = (id: string, objectId: string, range?: ByteRange) => objects().stream(keptObjectKey(id, objectId), range);
export const keptObjectIds = async (id: string): Promise<string[]> => {
  const prefix = keyOf(id, 'obj-');
  return (await objects().list(prefix)).map(key => key.slice(prefix.length));
};
export const removeKeptObject = (id: string, objectId: string): Promise<void> => objects().remove(keptObjectKey(id, objectId));

export const removeShare = (id: string): Promise<void> => {
  if (!SHARE_ID.test(id)) throw new Error('invalid share id');
  return objects().removeAll(`shares/${id}/`);
};

/**
 * The translations a share's readers caused, kept for the link (SECURITY.md M-56): `tr.<lookup>.<receipt>` holds one call, sealed by the reader's
 * page with the link's key, beside the relay's receipt; `inbox.<lookup>.<receipt>` is an empty marker the owner's device collects once. The
 * lookup is made from the link's key, the document and the language, so the server finds them again without learning which. Gone with the share.
 */
export const KEPT_LOOKUP = /^[A-Za-z0-9_-]{43}$/;
export const KEPT_NAME = /^[A-Za-z0-9_-]{43}\.[0-9a-f]{32}$/;
export const writeKept = async (id: string, name: string, bytes: Buffer): Promise<void> => {
  if (!KEPT_NAME.test(name)) throw new Error('invalid kept name');
  await objects().put(keyOf(id, `tr.${name}`), bytes);
  await objects().put(keyOf(id, `inbox.${name}`), Buffer.alloc(0));
};
export const readKept = (id: string, name: string): Promise<Buffer | null> => {
  if (!KEPT_NAME.test(name)) throw new Error('invalid kept name');
  return objects().get(keyOf(id, `tr.${name}`));
};
/** The names of what is kept for a lookup, or for every lookup of the share. */
export const keptNames = async (id: string, lookup?: string): Promise<string[]> => {
  if (lookup !== undefined && !KEPT_LOOKUP.test(lookup)) throw new Error('invalid lookup');
  const prefix = keyOf(id, lookup ? `tr.${lookup}.` : 'tr.');
  return (await objects().list(prefix)).map(key => key.slice(keyOf(id, 'tr.').length)).filter(name => KEPT_NAME.test(name));
};
/** What the owner's device has not collected yet. */
export const inboxNames = async (id: string): Promise<string[]> => {
  const prefix = keyOf(id, 'inbox.');
  return (await objects().list(prefix)).map(key => key.slice(prefix.length)).filter(name => KEPT_NAME.test(name));
};
export const removeInbox = (id: string, name: string): Promise<void> => {
  if (!KEPT_NAME.test(name)) throw new Error('invalid kept name');
  return objects().remove(keyOf(id, `inbox.${name}`));
};
