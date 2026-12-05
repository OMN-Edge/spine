/**
 * What every request to the server is built with and every refusal read by, on the page and in the core's worker alike: so it imports nothing.
 * The page's own wrapper of these (`api/http.ts`) adds asking for the password again and its `ApiError`.
 */

/** A request with `method` that sends `body` as JSON, saying so; with no body it says nothing of one (a server refuses an empty body that claims to be JSON). */
export const jsonInit = (method: string, body?: unknown): RequestInit =>
  body === undefined ? { method } : { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };

/** A refusal as an error: the server's own words where it sent them, else `fallback`, with its status and its machine-readable `code` where there is one. */
export type ResponseError = Error & { status: number; code?: string };

/** Reads the refusal `res` carries (its body is read): see `ResponseError`. */
export async function responseError(res: Response, fallback = `the server answered ${res.status}`): Promise<ResponseError> {
  const body = (await res.json().catch(() => ({}))) as { error?: unknown; code?: unknown };
  return Object.assign(new Error(typeof body.error === 'string' ? body.error : fallback), { status: res.status, code: typeof body.code === 'string' ? body.code : undefined });
}
