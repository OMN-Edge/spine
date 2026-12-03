import { ApiError } from '../../api';

/**
 * Ends the access to the records that the person gave the one who answers support: the day's link is ended first, and only when that is done is the
 * conversation told, since the card then reads "Nobody at Spine can read your documents now." A link that is no longer there is ended already; any other
 * failure stops here and is the caller's to show, with the access still marked, so the person can press Stop again.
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
