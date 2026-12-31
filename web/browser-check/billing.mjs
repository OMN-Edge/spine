// The stand-in billing service for the checks here: `server/src/testing/stand-in-billing-server.ts`, started with tsx. It is given where Spine is seen by the browser (`origin`) and where
// its server listens (`eventsTo`), and answers what the server's environment needs to use it. No provider is called and nothing is paid.
import { spawn } from 'node:child_process';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../..');

export async function startBilling({ origin, eventsTo, confirmMs = 2500 }) {
  const port = 5100 + Math.floor(Math.random() * 800); // clear of the ports Chrome refuses (5060, 5061)
  const child = spawn(path.join(root, 'node_modules/.bin/tsx'), ['src/testing/stand-in-billing-server.ts'], {
    cwd: path.join(root, 'server'), env: { PATH: process.env.PATH, HOME: process.env.HOME, PORT: String(port), SPINE_ORIGIN: origin, SPINE_EVENTS_TO: eventsTo, CONFIRM_MS: String(confirmMs) }, stdio: ['ignore', 'ignore', 'inherit'],
  });
  // However the check ends, the service ends with it.
  process.on('exit', () => child.kill());
  let exited = false;
  child.on('exit', () => { exited = true; });
  const url = `http://localhost:${port}`;
  for (let waited = 0; ; waited += 250) {
    if (exited || waited > 30000) { child.kill(); throw new Error('the stand-in billing service did not start'); }
    try { await fetch(url); break; } catch { await new Promise(done => setTimeout(done, 250)); }
  }
  return {
    url,
    // The key and the secret of `STAND_IN` in server/src/testing/stand-in-billing.ts, invented there.
    env: { SPINE_BILLING: 'on', SPINE_BILLING_URL: url, SPINE_BILLING_KEY: ['qk', 'test', 'standin'].join('_'), SPINE_BILLING_EVENTS_SECRET: ['standin', 'events', 'secret'].join('-') },
    /** The check's hand on the service: `hold` a plan, `fail` a renewal, `refund` a withdrawal; answers what it holds. */
    order: async body => (await fetch(`${url}/stand-in`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json(),
    close: () => child.kill(),
  };
}
