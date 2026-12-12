import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * What the device does with what waits in an app's inbox before a new approval ends it (docs/integrations.md, "Signing in again without the window"): it
 * takes it in, and says plainly what it could not; it never throws and never keeps the approval back. The inbox, its deliveries and the clinic are invented.
 */
const calls: string[] = [];
let inboxes: Array<Record<string, unknown>> = [];
let deliveries: Array<{ id: string; body: string; created_at: string }> = [];
let listFails = false;
let deliveriesFail = false;
let profile = 'profile-1';

vi.mock('./api', () => ({
  api: {
    inboxes: {
      list: async () => { if (listFails) throw new Error('offline'); return { inboxes }; },
      deliveries: async () => { if (deliveriesFail) throw new Error('offline'); return { deliveries }; },
      take: async (inbox: string, delivery: string, outcome: unknown) => {
        calls.push(`take ${inbox}/${delivery} ${JSON.stringify(outcome)}`);
        deliveries = deliveries.filter(d => d.id !== delivery);
        inboxes = inboxes.map(i => ({ ...i, waiting: deliveries.length }));
      },
      pin: async () => undefined,
    },
    sourceFiles: { uploadVisit: async () => ({}) },
    keptFiles: { offer: async () => ({}) },
  },
}));
vi.mock('./core/client', () => ({ device: { isOpen: () => true, profiles: async () => ({ current: profile }) } }));
vi.mock('./kept-files', () => ({ keptFilesChanged: () => undefined }));
vi.mock('./crypto/inbox', () => ({
  VISIT_ITEMS: 20,
  openInboxKey: async () => new Uint8Array(32),
  refusalReason: () => 'form',
  openDelivery: async () => ({ ok: true, envelope: { kind: 'visit', clinic: { name: 'Clinica Exemplu' }, visit: { date: '2026-12-09', files: [] } } }),
}));
vi.mock('./clinic-visit', async importOriginal => ({
  ...(await importOriginal<typeof import('./clinic-visit')>()),
  takeInVisit: async () => { calls.push('take in'); return { taken: 1, already: 0, refused: 0, dropped: 0 }; },
  offerStudies: async () => [],
}));

const { drainBeforeConsent } = await import('./inbox-intake');
const words = { t: (s: string) => s, tn: (_n: number, one: string) => one };
const unlocked = {} as never;
const inboxOf = (over: Record<string, unknown> = {}) => ({ id: 'inbox-old-000001', app_id: 'app-1', state: 'open', profile_id: 'profile-1', waiting: 1, label: 'Clinica Exemplu', public_key: 'k', sealed_private_key: 's', clinic_pin: 'p', ...over });

beforeEach(() => {
  calls.length = 0;
  listFails = false; deliveriesFail = false; profile = 'profile-1';
  deliveries = [{ id: 'delivery-000001', body: 'sealed', created_at: '2026-12-09T10:00:00.000Z' }];
  inboxes = [inboxOf()];
});

describe('taking in what waits before a new approval ends the inbox', () => {
  it('takes in a waiting visit and says nothing is left', async () => {
    const said: string[] = [];
    expect(await drainBeforeConsent(unlocked, 'app-1', t => said.push(t), words)).toEqual({ had: 1, left: 0 });
    // The files went to the records first, then the delivery was taken out as taken in.
    expect(calls).toEqual(['take in', 'take inbox-old-000001/delivery-000001 {"outcome":"taken"}']);
    expect(said.join(' ')).toContain('documents of a visit on');
  });

  it('has nothing to do when the app has no inbox, or nothing waits in it', async () => {
    inboxes = [];
    expect(await drainBeforeConsent(unlocked, 'app-1', () => undefined, words)).toEqual({ had: 0, left: 0 });
    inboxes = [inboxOf({ waiting: 0 })];
    expect(await drainBeforeConsent(unlocked, 'app-1', () => undefined, words)).toEqual({ had: 0, left: 0 });
    // Another app's inbox, or one that already ended, is not this app's to take in.
    inboxes = [inboxOf({ app_id: 'app-2' }), inboxOf({ state: 'ended' })];
    expect(await drainBeforeConsent(unlocked, 'app-1', () => undefined, words)).toEqual({ had: 0, left: 0 });
    expect(calls).toEqual([]);
  });

  it('says it could not tell what is left when the deliveries cannot be read, and does not throw', async () => {
    deliveriesFail = true;
    expect(await drainBeforeConsent(unlocked, 'app-1', () => undefined, words)).toEqual({ had: 1, left: null });
    expect(calls).toEqual([]);
  });

  it('says it could not tell when the server cannot be asked, and does not throw', async () => {
    listFails = true;
    expect(await drainBeforeConsent(unlocked, 'app-1', () => undefined, words)).toEqual({ had: 0, left: null });
  });

  it('counts what waits for records other than the ones open now as left: it cannot be taken into these', async () => {
    profile = 'profile-2';
    expect(await drainBeforeConsent(unlocked, 'app-1', () => undefined, words)).toEqual({ had: 1, left: 1 });
    expect(calls).toEqual([]);
  });
});
