import { getAccountsStore } from 'spine-core/store/index.js';

/**
 * What a clinic app's page sends beside each sealed key (docs/clinic-backbone.md, "Which versions a device believes"): the marks with a key pair, the link of a new version to the
 * one before, and the public key each copy was sealed to. A test whose subject is something else writes the call without them, and this adds what it left out, as the members' keys
 * are now. The server cannot check a mark or a proof, so one value stands for each
 * (the same for a call sent again).
 */
const key = () => 'm'.repeat(43);
type Body = Record<string, unknown>;

export async function sealedBody(method: string, url: string, payload: unknown): Promise<unknown> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || Buffer.isBuffer(payload)) return payload;
  const body = payload as Body;
  const [, clinic, rest = ''] = /^\/api\/backbone\/clinics(?:\/([^/?]+))?(\/[^?]*)?/.exec(url) ?? [];
  if (method === 'POST' && (url === '/api/backbone/clinics' || url === '/api/backbone/invites/accept')) return { start_mark: key(), key_slot: key(), ...(url.endsWith('/clinics') ? { recovery_mark: key() } : {}), ...body };
  if (!clinic || !['POST', 'PUT'].includes(method)) return payload;
  if (rest === '/me/key') return { start_mark: key(), key_slot: key(), ...body };
  if (rest === '/recovery') return { recovery_mark: key(), ...body };
  const store = getAccountsStore().backbone;
  const now = new Map((await store.members(clinic)).map(m => [m.id, m.public_key]));
  const to = (list: unknown) => (Array.isArray(list) ? list.map(k => (k && typeof k === 'object' && 'member_id' in k ? { public_key: now.get(String((k as Body).member_id)) ?? key(), ...(k as Body) } : k)) : list);
  const link = typeof body.version === 'number' && body.version > 1 ? { link: { follows: body.version - 1, proof: key() } } : {};
  if (rest === '/dropbox') return { ...body, wrapped: to(body.wrapped) };
  if (rest === '/keys') return { ...link, ...body, wrapped: to(body.wrapped) };
  if (rest === '/files' || /^\/files\/[^/]+\/keys$/.test(rest)) return { ...(rest === '/files' ? {} : link), ...body, keys: to(body.keys) };
  const member = /^\/(?:files\/[^/]+\/)?members\/([^/]+)(?:\/keys)?$/.exec(rest);
  if (member && ('keys' in body || 'wrapped' in body)) return { public_key: now.get(member[1]!) ?? key(), ...body };
  const ask = /^\/asks\/([^/]+)\/give$/.exec(rest);
  if (ask) return { public_key: now.get((await store.askById(clinic, ask[1]!))?.member_id ?? '') ?? key(), ...body };
  return payload;
}
