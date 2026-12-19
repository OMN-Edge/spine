import { describe, expect, it, vi } from 'vitest';

const server = vi.hoisted(() => ({ messages: vi.fn(async (_id: string, _after: number) => ({ messages: [] as Array<{ seq: number; mine: boolean; body: string; at: string }> })) }));
vi.mock('./api', () => ({ api: { connections: { pin: async () => undefined, messages: server.messages } } }));
vi.mock('./crypto/vault-state', () => ({ vaultState: { session: () => ({ unlocked: { publicKey: new Uint8Array(32) } }) } }));
// A message's seal is stood in for: its body is the message itself. The choice of key is the real one.
vi.mock('./crypto/practice', async importOriginal => ({
  ...(await importOriginal<typeof import('./crypto/practice')>()),
  pinKey: async () => 'sealed-pin',
  openPracticeMessage: async (_u: unknown, _k: unknown, body: string) => JSON.parse(body),
}));

import { readShares, sharesOf } from './practice';

Object.assign(globalThis, { localStorage: { getItem: () => null, setItem: () => undefined } });

const VISIT_END = '2026-03-04T11:30:00.000Z';
const CHOSEN_END = '2026-04-03T09:30:00.000Z';
const grants = [
  { share_id: 'share-visit', wrapped_key: 'w1', ends_at: VISIT_END },
  { share_id: 'share-chosen', wrapped_key: 'w2', ends_at: CHOSEN_END },
];
const shared = (until: string, documents: number, visit?: boolean) => JSON.stringify({ by: 'patient', kind: 'shared', text: 'invented', ask: null, documents, until, ...(visit ? { visit } : {}) });

/** "Open records" with two shares opened only the one that ends last; the doctor now chooses, told what each holds (docs/doctors.md). */
describe('what each of a patient’s shares holds, as the doctor’s device reads it', () => {
  it('is today’s visit, documents chosen with their count, or everything, matched by the share’s end, the one that ends last first', () => {
    const out = sharesOf(grants, [{ documents: 0, until: VISIT_END, visit: true }, { documents: 3, until: '2026-04-03T09:30:00Z' }]);
    expect(out.map(s => [s.grant.share_id, s.what])).toEqual([['share-chosen', { kind: 'documents', count: 3 }], ['share-visit', { kind: 'visit' }]]);
    expect(sharesOf(grants.slice(0, 1), [{ documents: 0, until: VISIT_END }])[0].what).toEqual({ kind: 'all' });
  });

  it('is unknown for a share no message of the patient’s tells of, and the share is still listed', () => {
    expect(sharesOf(grants, []).map(s => s.what)).toEqual([null, null]);
  });

  it('gives one message’s words to one share only, when two shares end at the same moment', () => {
    const same = [{ ...grants[0], share_id: 'a' }, { ...grants[0], share_id: 'b' }];
    expect(sharesOf(same, [{ documents: 0, until: VISIT_END, visit: true }]).map(s => s.what)).toEqual([{ kind: 'visit' }, null]);
  });

  it('stops reading when a full page does not move on, so a server that answers the same page again cannot keep it reading for ever', async () => {
    server.messages.mockReset();
    const stuck = Array.from({ length: 200 }, () => ({ seq: 0, mine: false, body: shared(VISIT_END, 0, true), at: VISIT_END }));
    server.messages.mockImplementation(async () => ({ messages: stuck }));
    const out = await readShares({ id: 'conn-0002', state: 'open', via: 'code', created_at: VISIT_END, ended_at: null, last_at: null, last_mine: false, unread: false, pin: null, name: null, public_key: 'A'.repeat(43), grants: grants.slice(0, 1) });
    expect(out[0].what).toEqual({ kind: 'visit' });
    expect(server.messages).toHaveBeenCalledTimes(1);
  });

  it('is read from every page of the patient’s messages, never from the doctor’s own', async () => {
    const page1 = Array.from({ length: 200 }, (_, i) => ({ seq: i + 1, mine: false, body: JSON.stringify({ by: 'patient', kind: 'text', text: 'hello' }), at: VISIT_END }));
    page1[3] = { ...page1[3], body: shared(VISIT_END, 0, true) };
    // A message of the doctor's that says the same would not be the patient's word for it.
    page1[4] = { ...page1[4], mine: true, body: shared(CHOSEN_END, 9) };
    server.messages.mockImplementation(async (_id, after) => ({ messages: after === 0 ? page1 : after === 200 ? [{ seq: 201, mine: false, body: shared(CHOSEN_END, 2), at: CHOSEN_END }] : [] }));
    const out = await readShares({ id: 'conn-0001', state: 'open', via: 'code', created_at: VISIT_END, ended_at: null, last_at: null, last_mine: false, unread: false, pin: null, name: 'Ana Exemplu', public_key: 'A'.repeat(43), grants });
    expect(out.map(s => s.what)).toEqual([{ kind: 'documents', count: 2 }, { kind: 'visit' }]);
    expect(server.messages.mock.calls.map(c => c[1])).toEqual([0, 200]);
  });
});
