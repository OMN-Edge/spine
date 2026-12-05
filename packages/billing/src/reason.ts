/** What a failure says of itself for a log line or a report: the error's message, never its stack or what it was carrying. */
export const reasonOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));
