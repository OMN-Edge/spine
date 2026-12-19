/**
 * Whether this instance is someone's own test copy: its address (`SPINE_DOMAIN`) is this machine (`localhost`, `127.0.0.1`, `[::1]`, a name under
 * `.localhost`) or a name under `.test`, which no one can register on the internet (RFC 6761). No address counts too: the links then point at
 * `localhost:3000`. What only a test copy may do (mail written to a file, `sandbox-people`) asks this first, so a real deployment refuses it.
 */
export function isLocalInstance(env: NodeJS.ProcessEnv = process.env): boolean {
  const domain = (env.SPINE_DOMAIN ?? '').trim().toLowerCase();
  if (!domain) return true;
  // Read as the links in mail read it (a URL's host), and only a host with a port at most: anything else in the value is refused.
  let url: URL;
  try { url = new URL(`http://${domain}`); } catch { return false; }
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash || domain.endsWith('/')) return false;
  const host = url.hostname;
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host.endsWith('.localhost') || host.endsWith('.test');
}

/** Whether every account in the store is under `.test` or `.localhost`: a test copy's database, not a real one reached from a test copy's shell. */
export function onlyTestPeople(emails: string[]): boolean {
  return emails.every(e => /\.(test|localhost)$/i.test(e.split('@')[1] ?? ''));
}
