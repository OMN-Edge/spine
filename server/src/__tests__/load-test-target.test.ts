import { afterAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * The load test (server/scripts/load-test.mjs, docs/testing.md) is for a test copy on this machine, with invented accounts: it refuses any other address,
 * whatever it is called, and a real Spine by its name. Nothing here connects to anything.
 */
const load = async () => (await import(/* @vite-ignore */ pathToFileURL(join(import.meta.dirname, '../../scripts/load-test.mjs')).href)) as { checkTarget(raw: string): string; verifyTarget(base: string): Promise<string> };

describe('the load test’s target', () => {
  it('takes this machine and the names that cannot be registered on the internet', async () => {
    const { checkTarget } = await load();
    expect(checkTarget('http://localhost:3000')).toBe('http://localhost:3000');
    expect(checkTarget('http://127.0.0.1:4100/x')).toBe('http://127.0.0.1:4100');
    expect(checkTarget('http://[::1]:3000')).toBe('http://[::1]:3000');
    expect(checkTarget('http://spine.test')).toBe('http://spine.test');
    expect(checkTarget('https://copy.localhost:8443')).toBe('https://copy.localhost:8443');
  });

  it('refuses a real Spine, a Pi’s public address, any other host, and an address that hides its host', async () => {
    const { checkTarget } = await load();
    for (const bad of [
      'https://spinevault.eu', 'https://www.spinevault.eu', 'https://spine.cocinda.net', 'http://spine.cocinda.net:3000', 'https://example.com', 'http://192.168.1.20:3000',
      'http://localhost.example.com', 'http://user:pw@localhost:3000', 'ftp://localhost', 'not an address', 'http://localhost@evil.example',
    ]) expect(() => checkTarget(bad), bad).toThrow();
  });
});

/** A stand-in answering at an address on this machine, as a tunnel to a real server, or a proxy, or a copy would. */
const servers: http.Server[] = [];
const stand = async (answer: (res: http.ServerResponse, port: number) => void) => {
  const server = http.createServer((_req, res) => answer(res, (server.address() as AddressInfo).port));
  servers.push(server);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};
afterAll(() => { for (const s of servers) s.close(); });

describe('what answers at the address, before anything is sent to it', () => {
  it('is taken when it says it is a test copy', async () => {
    const { verifyTarget } = await load();
    const base = await stand((res, port) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ issuer: `http://localhost:${port}` })); });
    await expect(verifyTarget(base)).resolves.toMatch(/^http:\/\/localhost:\d+$/);
  });

  it('is refused when it names a real Spine as its issuer, though the address is on this machine (a tunnel)', async () => {
    const { verifyTarget } = await load();
    const base = await stand(res => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ issuer: 'https://spinevault.eu' })); });
    await expect(verifyTarget(base)).rejects.toThrow(/refusing spinevault\.eu/);
  });

  it('is refused when it redirects, and the redirect is not followed', async () => {
    const { verifyTarget } = await load();
    let followed = false;
    const real = await stand(res => { followed = true; res.end('{}'); });
    const base = await stand(res => { res.statusCode = 302; res.setHeader('location', real + '/.well-known/openid-configuration'); res.end(); });
    await expect(verifyTarget(base)).rejects.toThrow(/redirected \(302\)/);
    expect(followed).toBe(false);
  });

  it('is refused when it is not a Spine at all', async () => {
    const { verifyTarget } = await load();
    const nothing = await stand(res => { res.statusCode = 404; res.end('no'); });
    await expect(verifyTarget(nothing)).rejects.toThrow(/did not describe itself/);
    const noIssuer = await stand(res => { res.setHeader('content-type', 'application/json'); res.end('{"x":1}'); });
    await expect(verifyTarget(noIssuer)).rejects.toThrow(/issuer/);
  });
});
