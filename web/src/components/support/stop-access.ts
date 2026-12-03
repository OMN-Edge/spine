import { ApiError } from '../../api';

/**
 * Ends the access to the records that the person gave the one who answers support: the day's link is ended first, and only when that is done is the
 * conversation told, since the card then reads "Nobody at Spine can read your documents now." One these records do not hold (ended already, or another
 * person's) is ended by the server, with the access it recorded (`endAccess`). Any other failure stops here and is the caller's to show, with the access
 * still marked, so the person can press Stop again.
 */
export async function stopRecordsAccess(
  link: string | null,
  deps: { revoke: (link: string) => Promise<unknown>; endAccess: () => Promise<unknown>; say: () => Promise<unknown> },
): Promise<void> {
  if (link) {
    await deps.revoke(link).catch(err => { if (!(err instanceof ApiError && err.status === 404)) throw err; });
  }
  await deps.endAccess();
  await deps.say();
}

/**
 * Lets the one who asked read the records: the share is made, the server is told of it, and only then is its key sent, so whatever opens can be stopped and ends
 * with the request. If either fails, what was made is ended, and the person is told it did not work (SECURITY.md S-119).
 */
export async function allowRecordsAccess<S extends { id: string }>(
  deps: { share: () => Promise<S>; record: (made: S) => Promise<unknown>; grant: (made: S) => Promise<unknown>; endAccess: () => Promise<unknown>; revoke: (link: string) => Promise<unknown> },
): Promise<void> {
  const made = await deps.share();
  try {
    await deps.record(made);
    await deps.grant(made);
  } catch (err) {
    await deps.endAccess().catch(() => undefined);
    await deps.revoke(made.id).catch(() => undefined);
    throw err;
  }
}
