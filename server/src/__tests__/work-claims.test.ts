import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildTestApp, loginSession } from './helpers/app.js';
import { OWNER_ID } from './helpers/seed.js';
import { getAccountsStore } from 'spine-core/store/index.js';

/**
 * Which of an account's devices reads a waiting upload (SECURITY.md M-55): a device claims it before reading, and another device of the account that
 * asks while the claim holds is told no, so the upload is read and paid for once. A claim that runs out, or is let go, is free again. Ids only.
 */
describe('claiming a waiting upload', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  let cookie: string;
  beforeAll(async () => { app = await buildTestApp(); cookie = await loginSession(app); });
  afterAll(async () => { await app.close(); });
  const ask = (body: Record<string, unknown>, c: string | null = cookie) => app.inject({ method: 'POST', url: '/api/vault/work', headers: c ? { cookie: c } : {}, payload: body });

  it('is held by one device at a time, renewed by it, and free again once it lets go', async () => {
    expect((await ask({ work: 'up-1', device: 'phone-0001', seconds: 300 })).json()).toEqual({ held: true });
    expect((await ask({ work: 'up-1', device: 'laptop-0001', seconds: 300 })).json()).toEqual({ held: false });
    expect((await ask({ work: 'up-1', device: 'phone-0001', seconds: 300 })).json()).toEqual({ held: true });
    expect((await ask({ work: 'read:up-1', device: 'laptop-0001' })).json()).toEqual({ held: true });
    // The laptop cannot let go of the phone's claim.
    await ask({ work: 'up-1', device: 'laptop-0001', release: true });
    expect((await ask({ work: 'up-1', device: 'laptop-0001' })).json()).toEqual({ held: false });
    await ask({ work: 'up-1', device: 'phone-0001', release: true });
    expect((await ask({ work: 'up-1', device: 'laptop-0001' })).json()).toEqual({ held: true });
  });

  it('is free once the claim ran out, as after a page that closed', async () => {
    const store = getAccountsStore();
    const past = new Date(Date.now() - 60_000).toISOString();
    expect(await store.usage.claimWork(OWNER_ID, 'up-2', 'closed-page', past, new Date(Date.now() - 120_000).toISOString())).toBe(true);
    expect((await ask({ work: 'up-2', device: 'laptop-0001' })).json()).toEqual({ held: true });
  });

  it('takes ids only, and needs a session', async () => {
    for (const bad of [{ work: 'up 3', device: 'phone-0001' }, { work: 'up-3', device: 'x' }, { work: 'a'.repeat(80), device: 'phone-0001' }, { device: 'phone-0001' }]) {
      expect((await ask(bad)).statusCode).toBe(400);
    }
    expect((await ask({ work: 'up-3', device: 'phone-0001' }, null)).statusCode).toBe(401);
  });
});

describe('a device that finds the upload claimed', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  beforeAll(async () => { app = await buildTestApp(); });
  afterAll(async () => { await app.close(); });

  it('leaves it waiting, unread and untouched, for the device that holds it', async () => {
    const { useWorkClaims } = await import('spine-core/work.js');
    const { startIngestionJob, getJobStatus } = await import('spine-core/ingestion/pipeline.js');
    const { seedSourceFile } = await import('./helpers/seed.js');
    const { getStore } = await import('spine-core/store/index.js');
    const asked: string[] = [];
    useWorkClaims({ claim: async id => { asked.push(id); return false; }, release: async () => undefined });
    try {
      const id = await seedSourceFile({ status: 'pending' });
      startIngestionJob(id, OWNER_ID);
      await expect.poll(() => getJobStatus(id)?.step).toBe('being read on another device');
      expect(getJobStatus(id)?.status).toBe('pending');
      expect(asked).toEqual([id]);
      expect((await getStore().sourceFiles.findFor(OWNER_ID, id))?.status).toBe('pending');
    } finally { useWorkClaims(null); }
  });
});
