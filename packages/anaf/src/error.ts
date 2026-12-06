/** A call to ANAF, or a document for it, that did not work; `retry` says whether the same call may succeed later (a network failure, a limit, ANAF's own fault) or not (it refused it). `unanswered`: the request went out and no answer came, so ANAF may have done what it asked. */
export class AnafError extends Error {
  constructor(message: string, readonly retry: boolean, readonly status: number | null = null, readonly unanswered = false) {
    super(message);
    this.name = 'AnafError';
  }
}

/** What a failure says of itself in a message: the error's message, never its stack or what it was carrying. */
export const reasonOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));
