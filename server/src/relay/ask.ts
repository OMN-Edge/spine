import { relaySettings } from '../routes/relay.js';
import { CHECK_PATH, OPERATOR_PASS, issueToken } from './token.js';

/**
 * Asks the relay what it runs, whether a provider is configured and answers for a model (`provider-check.ts`), or what its model reads of a price page (`price-reader.ts`): the relay alone holds the provider's credentials, so the page cannot
 * look for itself. The pass is the server's own, for a minute, and names no account. Null when this instance has no relay or it did not answer.
 */
export async function askRelay(input: Record<string, unknown> | null, fetcher: typeof fetch = fetch): Promise<Record<string, unknown> | null> {
  const settings = relaySettings();
  if (!settings) return null;
  try {
    const res = await fetcher(`${settings.url}${CHECK_PATH}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${issueToken(settings.secret, OPERATOR_PASS, 60_000).token}`, 'content-type': 'application/json' },
      body: JSON.stringify(input ?? {}),
      signal: AbortSignal.timeout(45_000),
    });
    return res.ok ? ((await res.json()) as Record<string, unknown>) : null;
  } catch { return null; }
}
