import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * What the device does with what waits in an app's inbox (docs/integrations.md, "Signing in again without the window"), by the chat panel's poll and by the
 * consent page before a new approval ends the inbox: each delivery is opened, refused or taken in, and said; a request for a link is kept; the page is told how
 * it went from what was counted, never that everything was taken in when something was not; it never throws and never waits for ever. The inbox, its
 * deliveries and the clinic are invented.
 */
const calls: string[] = [];
let inboxes: Array<Record<string, unknown>> = [];
let deliveries: Array<{ id: string; body: string; created_at: string }> = [];
let listFails = false;
let deliveriesFail = false;
let deliveriesHang = false;
let profile = 'profile-1';
let opened: Record<string, unknown> = {};
let visitGot = { taken: 1, already: 0, refused: 0, dropped: 0 };
let largeFiles: unknown[] = [];

vi.mock('./api', () => ({
  api: {
    inboxes: {
      list: async () => { if (listFails) throw new Error('offline'); return { inboxes }; },
      deliveries: async () => { if (deliveriesFail) throw new Error('offline'); if (deliveriesHang) return new Promise(() => undefined); return { deliveries }; },
      take: async (inbox: string, delivery: string, outcome: unknown) => {
        calls.push(`take ${inbox}/${delivery} ${JSON.stringify(outcome)}`);
        deliveries = deliveries.filter(d => d.id !== delivery);
        inboxes = inboxes.map(i => ({ ...i, waiting: deliveries.length }));
      },
      pin: async (inbox: string, key: string) => { calls.push(`pin ${inbox} ${key}`); },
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
  refusalReason: (why: string) => (why === 'malformed' ? 'form' : 'signature'),
  openDelivery: async () => opened,
}));
vi.mock('./clinic-visit', async importOriginal => ({
  ...(await importOriginal<typeof import('./clinic-visit')>()),
  takeInVisit: async () => { calls.push('take in'); await new Promise(r => setTimeout(r, 5)); return visitGot; },
  offerStudies: async () => largeFiles,
}));

const { afterDrain, drainBeforeConsent, needsTelling, takeInWaiting, trouble } = await import('./inbox-intake');
const words = { t: (s: string) => s, tn: (_n: number, one: string) => one };
const unlocked = {} as never;
const inboxOf = (over: Record<string, unknown> = {}) => ({ id: 'inbox-old-000001', app_id: 'app-1', state: 'open', profile_id: 'profile-1', waiting: 1, label: 'Clinica Exemplu', public_key: 'k', sealed_private_key: 's', clinic_pin: 'p', ...over });
const delivery = (n: number) => ({ id: `delivery-00000${n}`, body: 'sealed', created_at: '2026-12-09T10:00:00.000Z' });
const visit = { ok: true, envelope: { kind: 'visit', clinic: { name: 'Clinica Exemplu' }, visit: { date: '2026-12-09', files: [] } } };

beforeEach(() => {
  calls.length = 0;
  listFails = false; deliveriesFail = false; deliveriesHang = false; profile = 'profile-1';
  opened = visit;
  visitGot = { taken: 1, already: 0, refused: 0, dropped: 0 };
  largeFiles = [];
  deliveries = [delivery(1)];
  inboxes = [inboxOf()];
});

describe('taking in one inbox, as the chat panel does and the consent page does', () => {
  it('takes in a visit, says so, and counts it taken in whole', async () => {
    const said: string[] = [];
    const done = await takeInWaiting(unlocked, inboxOf() as never, t => said.push(t), words);
    expect(done).toMatchObject({ failed: 0, clean: 1, unclean: 0, requests: [] });
    expect(said).toEqual(done.notes);
    expect(said.join(' ')).toContain('documents of a visit on');
    expect(calls).toEqual(['take in', 'take inbox-old-000001/delivery-000001 {"outcome":"taken"}']);
  });

  it('takes out and says what is not a delivery of this clinic: refused, with the reason, counted, and said', async () => {
    opened = { ok: false, why: 'malformed' };
    const said: string[] = [];
    const done = await takeInWaiting(unlocked, inboxOf() as never, t => said.push(t), words);
    expect(calls).toEqual(['take inbox-old-000001/delivery-000001 {"outcome":"refused","reason":"form"}']);
    expect(done).toMatchObject({ clean: 0, unclean: 1, failed: 0 });
    expect(said).toEqual(['Something sent to “{name}” was not in a form Spine takes, and was not taken in.']);
    opened = { ok: false, why: 'not_signed' };
    deliveries = [delivery(2)];
    await takeInWaiting(unlocked, inboxOf() as never, t => said.push(t), words);
    expect(said.at(-1)).toContain('not signed by the clinic you connected');
  });

  it('pins the key the first delivery was signed with, once', async () => {
    opened = { ...visit, pinNow: 'pinned-key' };
    await takeInWaiting(unlocked, inboxOf({ clinic_pin: null }) as never, () => undefined, words);
    expect(calls).toContain('pin inbox-old-000001 pinned-key');
  });

  it('keeps a request for a link for the person to answer, and counts it neither taken in nor refused', async () => {
    opened = { ok: true, envelope: { kind: 'request', clinic: { name: 'Clinica Exemplu' }, at: '2026-12-09T10:00:00.000Z', request: { hours: 3, note: 'Ana, 10:00' } } };
    const done = await takeInWaiting(unlocked, inboxOf() as never, () => undefined, words);
    expect(done.requests).toEqual([expect.objectContaining({ delivery: 'delivery-000001', hours: 3, note: 'Ana, 10:00' })]);
    expect(done).toMatchObject({ clean: 0, unclean: 0 });
    expect(calls).toEqual([]);
  });

  it('counts a visit taken in part, or with a large file waiting for the person, as not taken in whole', async () => {
    visitGot = { taken: 1, already: 0, refused: 1, dropped: 0 };
    expect(await takeInWaiting(unlocked, inboxOf() as never, () => undefined, words)).toMatchObject({ clean: 0, unclean: 1 });
    deliveries = [delivery(2)];
    visitGot = { taken: 1, already: 0, refused: 0, dropped: 0 };
    largeFiles = [{}];
    const done = await takeInWaiting(unlocked, inboxOf() as never, () => undefined, words);
    expect(done).toMatchObject({ clean: 0, unclean: 1 });
    expect(done.notes.join(' ')).toContain('large file to keep');
  });

  it('shares the round that is running: the poll and the consent page asking together make one set of calls', async () => {
    const a = takeInWaiting(unlocked, inboxOf() as never, () => undefined, words);
    const b = takeInWaiting(unlocked, inboxOf() as never, () => undefined, words);
    expect(await a).toBe(await b);
    expect(calls.filter(c => c === 'take in')).toHaveLength(1);
    expect(calls.filter(c => c.startsWith('take inbox'))).toHaveLength(1);
    // A later round is a new one.
    deliveries = [delivery(2)];
    await takeInWaiting(unlocked, inboxOf() as never, () => undefined, words);
    expect(calls.filter(c => c === 'take in')).toHaveLength(2);
  });
});

describe('taking in what waits before a new approval ends the inbox', () => {
  it('takes in a waiting visit and says nothing is left or amiss', async () => {
    expect(await drainBeforeConsent(unlocked, 'app-1', () => undefined, words)).toMatchObject({ had: 1, left: 0, problems: 0 });
    expect(calls).toEqual(['take in', 'take inbox-old-000001/delivery-000001 {"outcome":"taken"}']);
  });

  it('does not say everything was taken in when a delivery was refused: it counts it, and tells what was said', async () => {
    opened = { ok: false, why: 'not_signed' };
    const said: string[] = [];
    const done = await drainBeforeConsent(unlocked, 'app-1', t => said.push(t), words);
    // Nothing is left in the inbox (the refused delivery was taken out), but not everything was taken in.
    expect(done.left).toBe(0);
    expect(done.problems).toBe(1);
    expect(needsTelling(done)).toBe(true);
    expect(done.notes).toEqual(said);
    expect(said[0]).toContain('not signed by the clinic you connected');
  });

  it('has nothing to do when the app has no inbox, or nothing waits in it', async () => {
    inboxes = [];
    expect(await drainBeforeConsent(unlocked, 'app-1', () => undefined, words)).toMatchObject({ had: 0, left: 0, problems: 0 });
    inboxes = [inboxOf({ waiting: 0 })];
    expect(await drainBeforeConsent(unlocked, 'app-1', () => undefined, words)).toMatchObject({ had: 0, left: 0 });
    // Another app's inbox, or one that already ended, is not this app's to take in.
    inboxes = [inboxOf({ app_id: 'app-2' }), inboxOf({ state: 'ended' })];
    expect(await drainBeforeConsent(unlocked, 'app-1', () => undefined, words)).toMatchObject({ had: 0, left: 0 });
    expect(calls).toEqual([]);
  });

  it('says it could not tell what is left when the deliveries cannot be read, and does not throw', async () => {
    deliveriesFail = true;
    const done = await drainBeforeConsent(unlocked, 'app-1', () => undefined, words);
    expect(done).toMatchObject({ had: 1, left: null });
    expect(needsTelling(done)).toBe(true);
    expect(calls).toEqual([]);
  });

  it('says it could not tell when the server cannot be asked, and does not throw', async () => {
    listFails = true;
    const done = await drainBeforeConsent(unlocked, 'app-1', () => undefined, words);
    expect(done.left).toBeNull();
    expect(done.had).toBe(0);
    expect(done.problems).toBeGreaterThan(0);
  });

  it('counts what waits for records other than the ones open now as left: it cannot be taken into these', async () => {
    profile = 'profile-2';
    expect(await drainBeforeConsent(unlocked, 'app-1', () => undefined, words)).toMatchObject({ had: 1, left: 1, problems: 1 });
    expect(calls).toEqual([]);
  });

  it('stops waiting for a delivery that never answers, and says it could not tell, instead of leaving the page on busy for ever', async () => {
    deliveriesHang = true;
    const done = await drainBeforeConsent(unlocked, 'app-1', () => undefined, words, 40);
    expect(done).toMatchObject({ had: 1, left: null });
    expect(needsTelling(done)).toBe(true);
  });
});

describe('at the click, after the drain', () => {
  const drained = (over: Partial<{ had: number; left: number | null; problems: number }> = {}) => ({ had: 1, left: 1, problems: 1, notes: [], ...over });

  it('stops on trouble the person has not been shown, and goes on at the next press with the same trouble', () => {
    const first = afterDrain('', drained());
    expect(first.proceed).toBe(false);
    expect(afterDrain(first.told, drained()).proceed).toBe(true);
  });

  it('goes on when nothing waits or all was taken in, and stops again for trouble that is new', () => {
    expect(afterDrain('', drained({ had: 0, left: 0, problems: 0 })).proceed).toBe(true);
    expect(afterDrain('', drained({ had: 2, left: 0, problems: 0 })).proceed).toBe(true);
    const shown = trouble(drained());
    expect(afterDrain(shown, drained({ left: 3, problems: 3, had: 3 })).proceed).toBe(false);
  });
});
