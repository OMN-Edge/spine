import { silentBody } from './app-requests';

/**
 * What the page does with the server's answer to a request for no window (`prompt=none`, docs/integrations.md): go where the server says, which is the
 * app's registered address with a code or an error; fall back to the normal window when the answer could not be had (the route's limit, the connection, an
 * answer that is not JSON), so the person is never left at a dead end; and say it is not a request Spine can answer when the server knows no such app or address
 * (404), where there is nowhere to go back to.
 */
export type SilentOutcome = { go: string } | { normal: string } | { failed: true };

/** The address the person goes back to must be a web address: whatever else the server sent is not gone to. */
const webAddress = (v: unknown): string | null => {
  if (typeof v !== 'string') return null;
  try { return ['http:', 'https:'].includes(new URL(v).protocol) ? v : null; } catch { return null; }
};

/** The same request, asked for the normal way: the window, with `none` taken out of `prompt`. */
export function withoutNone(search: string): string {
  const q = new URLSearchParams(search);
  const rest = (q.get('prompt') ?? '').split(' ').filter(v => v && v !== 'none');
  if (rest.length > 0) q.set('prompt', rest.join(' ')); else q.delete('prompt');
  return `/connect-app?${q}`;
}

export async function answerSilent(search: string, silent: (body: Record<string, string>) => Promise<{ redirect?: unknown }>): Promise<SilentOutcome> {
  let answer: { redirect?: unknown };
  try {
    answer = await silent(silentBody(search));
  } catch (err) {
    // No such app or address: nowhere to go. Anything else (a limit, the network, an answer that is not JSON): the window.
    return (err as { status?: number })?.status === 404 ? { failed: true } : { normal: withoutNone(search) };
  }
  const to = webAddress(answer?.redirect);
  return to ? { go: to } : { failed: true };
}
