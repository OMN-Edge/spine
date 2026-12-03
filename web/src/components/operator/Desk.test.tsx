import { describe, expect, it, vi } from 'vitest';

/**
 * What people compare when a key of support's is given or has changed comes from the keys their devices hold, never from what the server answers (SECURITY.md S-117,
 * S-118), and the desk opens nothing a person's message names until the answerer presses (S-121). The server of these tests is dishonest.
 */
/** A small stand-in for React's hooks, so the real components of the desk run with no DOM: state by call order, effects run after each render. */
const h = vi.hoisted(() => {
  const rt = { slots: [] as any[], i: 0, dirty: false, effects: [] as Array<() => void> };
  const same = (a?: any[], b?: any[]) => !!a && !!b && a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
  const slot = (make: () => any) => { const i = rt.i++; if (!(i in rt.slots)) rt.slots[i] = make(); return rt.slots[i]; };
  return {
    rt,
    hooks: {
      useState: (init: any) => { const s = slot(() => ({ v: typeof init === 'function' ? init() : init })); s.set ??= (n: any) => { const v = typeof n === 'function' ? n(s.v) : n; if (!Object.is(v, s.v)) { s.v = v; rt.dirty = true; } }; return [s.v, s.set]; },
      useMemo: (f: any, d: any[]) => { const s = slot(() => ({})); if (!same(s.d, d)) { s.v = f(); s.d = d; } return s.v; },
      useCallback: (f: any, d: any[]) => { const s = slot(() => ({})); if (!same(s.d, d)) { s.v = f; s.d = d; } return s.v; },
      useRef: (v: any) => slot(() => ({ current: v })),
      useEffect: (f: any, d?: any[]) => { const s = slot(() => ({})); if (!same(s.d, d)) { s.d = d; rt.effects.push(f); } },
    },
    api: {} as any,
    openShare: vi.fn(async () => undefined),
  };
});
vi.mock('react', async o => { const r = await o<any>(); return { ...r, ...h.hooks, default: { ...r.default, ...h.hooks } }; });
vi.mock('react-router-dom', () => ({ Link: () => null, useNavigate: () => () => undefined, useParams: () => ({ userId: 'maria' }) }));
const t = (s: string) => s;
vi.mock('../../i18n', () => ({ useI18n: () => ({ t, lang: 'en' }), inScreens: (_l: string, s: string) => s }));
const format = new Proxy({}, { get: () => () => '' });
vi.mock('../../format', () => ({ useFormat: () => format }));
vi.mock('../../core/client', () => ({ appFetch: async () => ({}), reader: { openShare: h.openShare }, readingShare: () => undefined, device: { isOpen: () => true } }));
const lines = () => [];
vi.mock('./AccountPage', () => ({ AccountFacts: () => null, useAccountLines: () => lines }));
vi.mock('../../api', () => ({ api: h.api, ApiError: class extends Error {} }));

import Desk from './Desk';
import { vaultState } from '../../crypto/vault-state';
import { createAccountKeys } from '../../crypto/keys';
import { sodium, toB64 } from '../../crypto/sodium';
import { pinSupportKey } from '../../crypto/support-pin';
import { SupportKeyChanged, useSupport } from '../support/useSupport';
import { giveSupportKey, keyCode, makeSupportKey, newRequest, openForAnswerer, openMessage, requestKeyForPerson, sealForAnswerer, sealMessage } from '../../crypto/support';

const kept = new Map<string, string>();
Object.assign(globalThis, {
  window: { setInterval: () => 0, clearInterval: () => undefined, open: vi.fn(), location: { search: '' } }, document: { visibilityState: 'visible' },
  localStorage: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) },
});
const FAST = { alg: 'argon2id13' as const, ops: 2, memKiB: 19456 };
const account = async () => (await createAccountKeys('a long enough master password', FAST)).unlocked;

/** Draws a component (or runs a hook) until nothing changes, keeping its state between draws. */
function mount(type: any, props?: any) {
  const slots: any[] = [];
  return async () => {
    let out: any;
    for (let quiet = 0, n = 0; quiet < 3 && n < 60; n++) {
      h.rt.slots = slots; h.rt.i = 0; h.rt.effects = []; h.rt.dirty = false;
      out = type(props);
      for (const e of h.rt.effects) e();
      await new Promise(r => setTimeout(r, 5));
      quiet = h.rt.dirty ? 0 : quiet + 1;
    }
    return out;
  };
}
function find(node: any, ok: (n: any) => boolean): any {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) { for (const c of node) { const f = find(c, ok); if (f) return f; } return null; }
  return ok(node) ? node : find(node.props?.children, ok);
}
const button = (tree: any, label: string) => find(tree, n => n.type === 'button' && n.props.children === label);
const codeOn = async (el: any) => find(await mount(el.type, el.props)(), n => String(n.props?.className).includes('font-mono')).props.children;
const signedIn = (unlocked: unknown) => vi.spyOn(vaultState, 'session').mockReturnValue({ unlocked } as never);
const keyView = (made: { pair: { id: string }; publicKey: string }, mine: unknown[], lie = '') =>
  ({ keys: [{ id: made.pair.id, public_key: made.publicKey, retired_at: null }], current: made.pair.id, mine, holders: [], own_public_key: lie, can_make: false });

/** The desk of `ana`, who holds the key, with `maria`'s request open. */
async function thread(ana: Awaited<ReturnType<typeof account>>, made: Awaited<ReturnType<typeof makeSupportKey>>, row: unknown, lie = '') {
  signedIn(ana);
  const wrote: Array<{ kind: string; body: string }> = [];
  h.api.desk = {
    key: async () => keyView(made, [{ key_id: made.pair.id, sealed: made.sealed, boxed: null, giver_public_key: null }], lie),
    requests: async () => ({ requests: [] }), person: async () => ({ person: { id: 'maria', email: 'm', name: 'Maria', language: 'en' }, requests: [row] }),
    write: async (_id: string, kind: string, body: string) => { wrote.push({ kind, body }); return { seq: 2 }; },
  };
  h.api.admin = { notices: async () => ({ notices: { languages: ['en'] } }), account: async () => ({ account: null }) };
  h.api.deskAssist = async () => ({ answer: null, draft: null, from: 'en' });
  const open = await mount(Desk, { jobs: {}, email: null })();
  const el = find(await mount(open.type, open.props)(), n => n.type?.name === 'Thread');
  return { draw: mount(el.type, el.props), wrote, open };
}
const rowOf = (r: Awaited<ReturnType<typeof newRequest>>, more: object = {}, messages: unknown[] = []) => ({
  id: r.id, key_id: r.key_id, state: 'answered', opened_at: 'x', last_at: 'x', last_from: 'support', closed_at: null, access: null, wrapped_support: r.wrapped_support, context: r.context,
  messages: [{ seq: 1, author: 'person', kind: 'text', body: r.body, at: 'x', name: null }, ...messages], ...more,
});

describe('the keys of support, with a server that lies', () => {
  it('shows a new answerer the code of the key they hold, whatever the server says theirs is', async () => {
    const [s, admin, ana, server] = [await sodium(), await account(), await account(), await account()];
    const made = await makeSupportKey(admin);
    signedIn(ana);
    h.api.desk = { key: async () => keyView(made, [], toB64(s, server.publicKey)) };
    const waiting = await mount(Desk, { jobs: {}, email: null })();
    expect(await codeOn(waiting)).toBe(await keyCode(toB64(s, ana.publicKey), 'person'));
  });

  it('asks for the records with the answerer’s own key, so Allow seals them to nobody else', async () => {
    const [s, ana, maria, server] = [await sodium(), await account(), await account(), await account()];
    const made = await makeSupportKey(ana);
    const r = await newRequest(maria, { id: made.pair.id, public_key: made.publicKey }, 'help', {});
    const { draw, wrote } = await thread(ana, made, rowOf(r), toB64(s, server.publicKey));
    button(await draw(), 'Ask to see the records').props.onClick();
    button(await draw(), 'Send the request').props.onClick();
    await draw();
    expect(wrote.map(w => w.kind)).toEqual(['records_ask']);
    const ask = await openMessage<{ by: string }>((await requestKeyForPerson(maria, r.id, r.wrapped_user))!, r.id, 'support', 'records_ask', wrote[0]!.body);
    const boxed = await sealForAnswerer('the-share-key', ask!.by);
    expect(await openForAnswerer(ana, boxed)).toBe('the-share-key');
    expect(await openForAnswerer(server, boxed)).toBeNull();
  });

  it('takes a support key that came in a box only after its code was compared, and shows the code of the one the desk holds', async () => {
    const [s, ana, server] = [await sodium(), await account(), await account()];
    const planted = await makeSupportKey(server);
    const boxed = await giveSupportKey(server, planted.pair, toB64(s, ana.publicKey));
    signedIn(ana);
    const keep = vi.fn(async () => ({ ok: true }));
    h.api.desk = { key: async () => keyView(planted, [{ key_id: planted.pair.id, sealed: null, boxed, giver_public_key: toB64(s, server.publicKey) }]), keep };
    const offered = await mount(Desk, { jobs: {}, email: null })();
    expect(await codeOn(offered)).toBe(await keyCode(planted.publicKey, 'support'));
    expect(keep).not.toHaveBeenCalled();
    button(await mount(offered.type, offered.props)(), 'The codes match').props.onClick();
    await new Promise(r => setTimeout(r, 20));
    expect(keep).toHaveBeenCalledTimes(1);
    // The other side of the comparison: the desk of someone who holds a key shows that key's own code.
    const real = await makeSupportKey(ana);
    const r = await newRequest(ana, { id: real.pair.id, public_key: real.publicKey }, 'help', {});
    const { open } = await thread(ana, real, rowOf(r));
    expect(open.props.current.publicKey).toEqual(real.pair.publicKey);
  });

  it('shows the person the code of the key they write to, and lets them accept only the one they compared', async () => {
    const [maria, server] = [await account(), await account()];
    const [real, fake, later] = await Promise.all([makeSupportKey(server), makeSupportKey(server), makeSupportKey(server)]);
    signedIn(maria);
    pinSupportKey(maria.publicKey, real.publicKey);
    let handed = fake;
    const open = vi.fn(async () => ({ ok: true }));
    h.api.support = { key: async () => ({ key: { id: handed.pair.id, public_key: handed.publicKey } }), requests: async () => ({ requests: [] }), open };
    const draw = mount(() => useSupport(true));
    const support = await draw();
    expect(support.code).toBe(await keyCode(real.publicKey, 'support'));
    const refused = await support.write('help', {} as never).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(SupportKeyChanged);
    expect(refused.keyCode).toBe(await keyCode(fake.publicKey, 'support'));
    // The server changes the key again while the person compares: what they accept is the one whose code they read.
    handed = later;
    await support.refresh();
    support.acceptKey(refused.publicKey);
    expect(await (await draw()).write('help', {} as never).catch((e: unknown) => e)).toBeInstanceOf(SupportKeyChanged);
    expect(open).not.toHaveBeenCalled();
  });

  it('opens records on the answerer’s press and not by itself, and only the share the server recorded for the request', async () => {
    const [s, ana, maria] = [await sodium(), await account(), await account()];
    const made = await makeSupportKey(ana);
    const r = await newRequest(maria, { id: made.pair.id, public_key: made.publicKey }, 'help', {});
    const grant = async (link: string, seq: number) => ({
      seq, author: 'person', kind: 'records_grant', at: 'x', name: null,
      body: await sealMessage(r.requestKey, r.id, 'person', 'records_grant', { link, key_boxed: await sealForAnswerer(toB64(s, new Uint8Array(32).fill(seq)), toB64(s, ana.publicKey)) }),
    });
    const access = { link: 'recorded-link', until: new Date(Date.now() + 3_600_000).toISOString(), by: 'Ana' };
    const { draw } = await thread(ana, made, rowOf(r, { access }, [await grant('recorded-link', 2), await grant('another-link', 3)]));
    const tree = await draw();
    expect(h.openShare).not.toHaveBeenCalled();
    button(tree, 'Open the records').props.onClick();
    await draw();
    expect(h.openShare.mock.calls).toEqual([['recorded-link', toB64(s, new Uint8Array(32).fill(2))]]);
  });
});
