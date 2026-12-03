/**
 * What the shared code asks of the device about long work, so a batch of uploads survives a page that is closed and is read by one device at a time.
 * The device registers both (`web/src/core/boot.ts`); a process with neither (the server's tests) saves nothing ahead and claims nothing.
 *
 * - **Saving now**: an upload's file and row are safe once the vault has them. A zip's files are held unread until they are, so a page closed in the
 *   middle loses nothing that was saved, and any device that opens the account later finds them waiting and reads them (`resumeStalledJobs`).
 * - **Claims**: with the account open on two devices, each would read the same waiting upload and pay twice. Before reading one a device claims it at
 *   the server for a while, renews the claim while it reads and lets it go after; another device that finds it claimed waits. A claim names an
 *   upload's id and a device's random id, nothing of what is in it (SECURITY.md M-55).
 */
export interface WorkClaims {
  /** True when this device holds the claim on `id` now (it was free, ran out, or was already this device's). */
  claim(id: string): Promise<boolean>;
  release(id: string): Promise<void>;
}

/**
 * What this device remembers of a file it is opening (drawing its pages, taking its text), which a page that dies in the middle of leaves behind: how many
 * times that happened, so a file that stops the app is not begun again at every start (SECURITY.md S-128).
 */
export interface FileStops {
  begun(id: string): Promise<void>;
  ended(id: string): Promise<void>;
  /** The times it was begun and never ended. */
  count(id: string): Promise<number>;
}
/** An upload whose file stopped the app this many times is failed, not begun again: it can then be deleted, or tried again by the person. */
export const MAX_STOPS = 2;

let stops: FileStops | null = null;
export function useFileStops(next: FileStops | null): void { stops = next; }
/** Best effort: a device that keeps nothing remembers no stop. */
export const fileStops: FileStops = {
  begun: async id => { await stops?.begun(id).catch(() => undefined); },
  ended: async id => { await stops?.ended(id).catch(() => undefined); },
  count: async id => (await stops?.count(id).catch(() => 0)) ?? 0,
};

let saveNowImpl: (() => Promise<void>) | null = null;
let claims: WorkClaims | null = null;

export function useSaveNow(next: (() => Promise<void>) | null): void { saveNowImpl = next; }
export function useWorkClaims(next: WorkClaims | null): void { claims = next; }

/** Saves what changed to the vault now. A failure is the device's to retry; the caller goes on. */
export async function saveNow(): Promise<void> {
  if (saveNowImpl) await saveNowImpl().catch(() => undefined);
}

/** How long a claim lasts unless it is renewed: long enough for a slow page, short enough that a closed one does not hold the work for long. */
export const CLAIM_SECONDS = 5 * 60;
/** How often a claim is renewed while the work runs. */
const RENEW_MS = 60_000;

/**
 * Claims `id` for this device, and keeps the claim while the work runs. Null when another device holds it. A claim that cannot be asked for (the server
 * does not answer) is taken as granted: reading twice costs a little, never reading costs the person their documents.
 */
export async function holdWork(id: string): Promise<{ release(): void } | null> {
  if (!claims) return { release: () => undefined };
  const held = claims;
  const granted = await held.claim(id).catch(() => true);
  if (!granted) return null;
  const timer = setInterval(() => { void held.claim(id).catch(() => undefined); }, RENEW_MS);
  return { release: () => { clearInterval(timer); void held.release(id).catch(() => undefined); } };
}
