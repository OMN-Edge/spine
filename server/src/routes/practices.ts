import type { FastifyInstance } from 'fastify';
import { randomBytes, randomUUID } from 'node:crypto';
import { getAccountsStore } from 'spine-core/store/index.js';
import { requireAuth, requireRecentAuth } from 'spine-core/routes/middleware.js';
import type { PracticeFields, PracticeLinkRecord, PracticeRecord, PracticeRegister } from 'spine-core/store/types.js';
import { publicUrl } from 'spine-core/config.js';
import { needs, type Doors } from '../staff/jobs.js';
import { SHARE_ID } from '../shared-files.js';
import { mailAfter } from '../identity/index.js';
import { CMSR_NUMBER, REGISTER_BODIES, foldName, isCmrAddress, registerLink, sameName, type RegisterEntry } from '../practices/register.js';
import { practiceAskMail, practiceDecisionMail, practiceMessageMail } from '../practices/mail.js';
import { recipientOf } from '../mail/i18n.js';
import { adminEmails } from '../config.js';

/**
 * Doctors on Spine (docs/doctors.md, SECURITY.md **M-60**). A doctor opens a practice beside their own records; a patient connects with it
 * by its code or its address, or says yes to a doctor who read a link they sent; a share can be addressed to a doctor (its key sealed to
 * the doctor's account key on the patient's device); and the two write to each other in sealed messages. The server keeps the public
 * profile, who is connected with whom and when, and sealed bytes. A patient is never found by a doctor: every connection starts with the
 * patient.
 */
const LIMITS = { title: 20, name: 80, practises: 120, about: 600, language: 40, languages: 12, hours: 120, place: 160, places: 8, photo: 200_000, note: 300 };
const MESSAGE_BYTES = 12_000; // a 4,000-character message, sealed and in base64
const PIN_BYTES = 400;
const WRAPPED_BYTES = 400;
const MESSAGES_A_DAY = 50;
const SLUG = /^[a-z0-9]{10}$/;
const PHOTO = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;
const b64 = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max && /^[A-Za-z0-9_-]+$/.test(v);
const line = (v: unknown, max: number): string | null => (typeof v === 'string' && v.length <= max && !/[\u0000-\u001f]/.test(v) ? v.trim() : null);

/** A practice's address: ten lower-case letters and digits, random. */
const newSlug = () => {
  const alphabet = 'abcdefghijkmnopqrstuvwxyz23456789';
  return Array.from(randomBytes(10), b => alphabet[b % alphabet.length]).join('');
};

/** What a doctor sends of their profile, checked field by field; null when any is not what it may be. */
function fieldsOf(body: Record<string, unknown>): PracticeFields | null {
  const title = line(body.title ?? '', LIMITS.title);
  const name = line(body.name ?? '', LIMITS.name);
  const practises = line(body.practises ?? '', LIMITS.practises);
  const about = typeof body.about === 'string' && body.about.length <= LIMITS.about ? body.about.trim() : body.about === undefined ? '' : null;
  const hours = line(body.hours ?? '', LIMITS.hours);
  const lists = (v: unknown, n: number, each: number) => (Array.isArray(v) && v.length <= n ? v.map(x => line(x, each)) : v === undefined ? [] : null);
  const languages = lists(body.languages, LIMITS.languages, LIMITS.language);
  const places = lists(body.places, LIMITS.places, LIMITS.place);
  const photo = body.photo === null || body.photo === undefined ? null : typeof body.photo === 'string' && body.photo.length <= LIMITS.photo && PHOTO.test(body.photo) ? body.photo : undefined;
  if ([title, name, practises, about, hours].some(v => v === null) || !languages || !places || languages.includes(null) || places.includes(null) || photo === undefined) return null;
  return { title: title!, name: name!, practises: practises!, about: about!, hours: hours!, languages: (languages as string[]).filter(Boolean), places: (places as string[]).filter(Boolean), photo };
}

/** What the register said, kept: an entry, or null for none (or not asked; `asked` tells them apart where it matters). */
const foundOf = (kept: string | null): RegisterEntry | null => { if (!kept) return null; const v = JSON.parse(kept) as RegisterEntry | { none: true }; return 'none' in v ? null : v; };

/** What anyone with a practice's address reads: the doctor's own words, the register entry as stated, and the key a patient pins. */
const publicOf = (p: PracticeRecord, publicKey: string | null) => ({
  slug: p.slug, title: p.title, name: p.name, practises: p.practises, about: p.about, languages: p.languages, hours: p.hours, places: p.places, photo: p.photo,
  register: p.register_body ? { body: p.register_body, number: p.register_number, link: registerLink(p.register_body, p.register_number ?? '', p.register_link) } : null,
  public_key: publicKey,
});

/** The doctor's own view of their practice: what anyone reads, and where it stands. */
const ownOf = (p: PracticeRecord, publicKey: string | null) => ({ ...publicOf(p, publicKey), state: p.state, review_note: p.review_note, register_found: foundOf(p.register_found), register_at: p.register_at });

const linkOut = (l: PracticeLinkRecord, side: 'patient' | 'doctor') => ({
  id: l.id, state: l.state, via: l.via, created_at: l.created_at, ended_at: l.ended_at, last_at: l.last_at,
  last_mine: l.last_from === (side === 'patient' ? l.user_id : l.practice_user_id),
  unread: !!l.last_at && l.last_from !== (side === 'patient' ? l.user_id : l.practice_user_id) && ((side === 'patient' ? l.patient_seen_at : l.doctor_seen_at) ?? '') < l.last_at,
  pin: side === 'patient' ? l.patient_pin : l.doctor_pin,
});

export interface PracticeRouteOptions extends Partial<Doors> {
  /** Asks the dentists' register for a number (`practices/register.ts`); null where nothing is looked up (`SPINE_REGISTER_LOOKUP=off`), so the review says it was not asked. */
  lookUp: ((number: string) => Promise<RegisterEntry | null>) | null;
}

export async function practiceRoutes(app: FastifyInstance, opts: PracticeRouteOptions) {
  const store = () => getAccountsStore();
  const doors: Doors = { admins: opts.admins ?? (() => adminEmails()), secondStep: opts.secondStep ?? true };
  const deskLook = needs(doors, 'support', 'look');
  const deskChange = needs(doors, 'support', 'change');
  const keyOf = async (userId: string) => (await store().vault.getKeys(userId))?.public_key ?? null;
  /** The register step for an entry: a dentist's number looked up once and the name compared, everything else left for a person. */
  const checkRegister = async (userId: string, p: PracticeRecord, entry: { body: PracticeRegister; number: string; link: string | null }, log: { warn: (o: object, m: string) => void }) => {
    let found: RegisterEntry | null = null;
    // What the review is told: the entry the register gave, that it gave none (`{"none":true}`), or nothing when it was not asked or did not answer.
    let said: string | null = null;
    if (entry.body === 'cmsr' && opts.lookUp) {
      try { found = await opts.lookUp(entry.number); said = JSON.stringify(found ?? { none: true }); } catch (err) { log.warn({ err: (err as Error).message }, 'the dentists’ register did not answer'); }
    }
    const opens = entry.body === 'cmsr' && !!found && /^activ/i.test(found.status) && sameName(p.name, found.name);
    await store().practices.setRegister(userId, { body: entry.body, number: entry.number, link: entry.link, found: said }, opens ? 'open' : 'review', new Date().toISOString());
    // What the store made of it: a practice a person declined waits for one again, whatever the lookup said.
    return { state: (await store().practices.mine(userId))?.state === 'open' ? 'open' as const : 'review' as const, found };
  };
  const openPractice = async (userId: string) => { const p = await store().practices.mine(userId); return p?.state === 'open' ? p : null; };

  // ---- The doctor's own practice ----

  app.get('/api/practice', { preHandler: [requireAuth] }, async (req, reply) => {
    const p = await store().practices.mine(req.userId);
    return reply.header('Cache-Control', 'no-store').send({ practice: p ? ownOf(p, await keyOf(req.userId)) : null });
  });

  app.put<{ Body: Record<string, unknown> }>('/api/practice', { preHandler: [requireAuth], bodyLimit: 300_000 }, async (req, reply) => {
    const fields = fieldsOf(req.body ?? {});
    if (!fields) return reply.status(400).send({ error: 'one of the fields is too long or not what it may be' });
    const before = await store().practices.mine(req.userId);
    let p = await store().practices.save(req.userId, fields, newSlug(), new Date().toISOString());
    // A name is what the register step checked: changed once a practice has an entry, it is checked again (a dentist's looked up anew, any other
    // waiting for a person), so a practice cannot open under one name and then go on under another.
    if (before?.register_body && foldName(`${before.name}`) !== foldName(p.name)) {
      await checkRegister(req.userId, p, { body: before.register_body, number: before.register_number ?? '', link: before.register_link }, req.log);
      p = (await store().practices.mine(req.userId))!;
    }
    return reply.send({ practice: ownOf(p, await keyOf(req.userId)) });
  });

  // The register entry. A dentist's number is looked up once in the college's public register: an active entry under the name the doctor gave
  // opens the practice; anything else, and every physician (whose register forbids automated lookups), waits for a person (support, change).
  app.post<{ Body: { body?: unknown; number?: unknown; link?: unknown } }>('/api/practice/register', {
    preHandler: [requireAuth], config: { rateLimit: { max: 10, timeWindow: '1 hour' } },
  }, async (req, reply) => {
    const { body, number, link } = req.body ?? {};
    const p = await store().practices.mine(req.userId);
    if (!p || !p.name.trim()) return reply.status(409).send({ error: 'write your name on the profile first', code: 'no_profile' });
    if (!REGISTER_BODIES.includes(body as PracticeRegister)) return reply.status(400).send({ error: 'cmsr, cmr or other' });
    const now = new Date().toISOString();
    if (body === 'cmsr') {
      if (typeof number !== 'string' || !CMSR_NUMBER.test(number)) return reply.status(400).send({ error: 'eight digits', code: 'number' });
      return reply.send(await checkRegister(req.userId, p, { body: 'cmsr', number, link: null }, req.log));
    }
    if (body === 'cmr') {
      if (typeof link !== 'string' || !isCmrAddress(link)) return reply.status(400).send({ error: 'the address the QR code on your certificate opens, on regmed.cmr.ro', code: 'link' });
      await store().practices.setRegister(req.userId, { body: 'cmr', number: typeof number === 'string' ? number.slice(0, 20) : '', link, found: null }, 'review', now);
      return reply.send({ state: 'review', found: null });
    }
    const n = line(number, 60);
    const l = typeof link === 'string' && link.length <= 500 && /^https:\/\//.test(link) ? link : null;
    if (!n) return reply.status(400).send({ error: 'the register and your number in it', code: 'number' });
    await store().practices.setRegister(req.userId, { body: 'other', number: n, link: l, found: null }, 'review', now);
    return reply.send({ state: 'review', found: null });
  });

  // The patients connected with the practice, what each shares with it now, and the asks it sent; each patient's public key comes with them for
  // the doctor's device to check against its own pin.
  app.get('/api/practice/patients', { preHandler: [requireAuth] }, async (req, reply) => {
    const s = store();
    const now = new Date().toISOString();
    const [links, grants, asks] = await Promise.all([s.practices.patientsOf(req.userId), s.practices.grantsTo(req.userId, now), s.practices.asksBy(req.userId)]);
    const people = await Promise.all(links.map(async l => ({ l, u: await s.users.findById(l.user_id), key: await keyOf(l.user_id) })));
    return reply.header('Cache-Control', 'no-store').send({
      patients: people.map(({ l, u, key }) => ({ ...linkOut(l, 'doctor'), name: u?.display_name?.trim() || null, public_key: key, grants: grants.filter(g => g.user_id === l.user_id).map(g => ({ share_id: g.share_id, wrapped_key: g.wrapped_key, ends_at: g.ends_at })) })),
      // An ask is told as waiting whatever its answer, so a "no" is never learned; once yes, the patient is in the list above.
      asks: asks.filter(a => a.state !== 'yes').map(a => ({ id: a.id, share_id: a.share_id, created_at: a.created_at, state: 'waiting' as const })),
    });
  });

  // A doctor who read a patient's link asks to connect. The link must be live; one ask for each link. Told the same whatever the patient said before.
  app.post<{ Body: { share_id?: unknown; note?: unknown } }>('/api/practice/asks', { preHandler: [requireAuth], config: { rateLimit: { max: 20, timeWindow: '1 hour' } } }, async (req, reply) => {
    const { share_id: shareId, note } = req.body ?? {};
    const text = line(note ?? '', LIMITS.note);
    if (typeof shareId !== 'string' || !SHARE_ID.test(shareId) || text === null) return reply.status(400).send({ error: 'the link and a short note' });
    if (!(await openPractice(req.userId))) return reply.status(409).send({ error: 'only an open practice can ask', code: 'no_practice' });
    const bundle = await store().shared.get(shareId);
    if (!bundle || bundle.kind !== 'share' || bundle.revokedAt || bundle.expiresAt <= new Date().toISOString() || bundle.userId === req.userId) return reply.status(404).send({ error: 'no such link' });
    const done = await store().practices.ask(req.userId, bundle.userId, shareId, text, randomUUID(), new Date().toISOString());
    if (done === 'ok') {
      const asked = (await store().practices.asksTo(bundle.userId)).some(a => a.share_id === shareId && a.practice_user_id === req.userId);
      const owner = asked ? await store().users.findById(bundle.userId) : null;
      if (owner) mailAfter(owner.id, practiceAskMail(recipientOf(owner)), 'practice_ask');
    }
    return reply.send({ ok: true });
  });

  // The shares addressed to this practice that are live: their keys sealed to the doctor's account key.
  app.get('/api/practice/grants', { preHandler: [requireAuth] }, async (req, reply) => {
    const grants = await store().practices.grantsTo(req.userId, new Date().toISOString());
    return reply.header('Cache-Control', 'no-store').send({ grants: grants.map(g => ({ share_id: g.share_id, wrapped_key: g.wrapped_key, ends_at: g.ends_at, patient: g.user_id })) });
  });

  // ---- Anyone with the address ----

  // A practice's profile, as a patient reads it before connecting: only an open one, and nothing but what the doctor wrote to be read.
  app.get<{ Params: { slug: string } }>('/api/dr/:slug', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req, reply) => {
    if (!SLUG.test(req.params.slug)) return reply.status(404).send({ error: 'no such practice' });
    const p = await store().practices.bySlug(req.params.slug);
    if (!p || p.state !== 'open') return reply.status(404).send({ error: 'no such practice' });
    return reply.header('Cache-Control', 'no-store').send({ practice: publicOf(p, await keyOf(p.user_id)) });
  });

  // ---- The patient's side ----

  // The doctors a patient is connected with (their profiles and keys), the asks waiting for an answer, and the shares addressed to each.
  app.get('/api/connections', { preHandler: [requireAuth] }, async (req, reply) => {
    const s = store();
    const now = new Date().toISOString();
    const [links, asks, grants] = await Promise.all([s.practices.linksOf(req.userId), s.practices.asksTo(req.userId), s.practices.grantsBy(req.userId, now)]);
    const practices = new Map((await s.practices.ofUsers([...new Set([...links.map(l => l.practice_user_id), ...asks.map(a => a.practice_user_id)])])).map(p => [p.user_id, p]));
    const keys = new Map(await Promise.all([...practices.keys()].map(async id => [id, await keyOf(id)] as const)));
    const doctor = (id: string) => { const p = practices.get(id); return p ? publicOf(p, keys.get(id) ?? null) : null; };
    return reply.header('Cache-Control', 'no-store').send({
      connections: links.map(l => ({ ...linkOut(l, 'patient'), doctor: doctor(l.practice_user_id), grants: grants.filter(g => g.practice_user_id === l.practice_user_id).map(g => ({ share_id: g.share_id, ends_at: g.ends_at })) })).filter(c => c.doctor),
      asks: asks.map(a => ({ id: a.id, share_id: a.share_id, note: a.note, created_at: a.created_at, doctor: doctor(a.practice_user_id) })).filter(a => a.doctor),
    });
  });

  // A patient connects with an open practice, by its code at the desk or its profile's address.
  app.post<{ Body: { slug?: unknown; via?: unknown } }>('/api/connections', { preHandler: [requireAuth], config: { rateLimit: { max: 20, timeWindow: '1 hour' } } }, async (req, reply) => {
    const { slug, via } = req.body ?? {};
    if (typeof slug !== 'string' || !SLUG.test(slug) || (via !== 'code' && via !== 'profile')) return reply.status(400).send({ error: 'the practice’s address and how you came to it' });
    const p = await store().practices.bySlug(slug);
    if (!p || p.state !== 'open') return reply.status(404).send({ error: 'no such practice' });
    if (p.user_id === req.userId) return reply.status(409).send({ error: 'this is your own practice', code: 'own' });
    const l = await store().practices.connect(req.userId, p.user_id, via, randomUUID(), new Date().toISOString());
    if (l.state === 'ended') return reply.status(409).send({ error: 'this doctor ended the connection', code: 'ended_by_doctor' });
    return reply.send({ connection: { ...linkOut(l, 'patient'), doctor: publicOf(p, await keyOf(p.user_id)) } });
  });

  // The patient's answer to a doctor's ask: yes connects them; "never" keeps that practice from being shown to them again.
  app.post<{ Params: { id: string }; Body: { answer?: unknown } }>('/api/connection-asks/:id/answer', { preHandler: [requireAuth] }, async (req, reply) => {
    const answer = req.body?.answer;
    if (answer !== 'yes' && answer !== 'no' && answer !== 'never') return reply.status(400).send({ error: 'yes, no or never' });
    const now = new Date().toISOString();
    // A yes is kept only for a practice that is open now: otherwise the ask stays waiting, to be answered when it is.
    const waiting = (await store().practices.asksTo(req.userId)).find(a => a.id === req.params.id);
    if (!waiting) return reply.status(404).send({ error: 'no such ask' });
    const p = await store().practices.mine(waiting.practice_user_id);
    if (answer === 'yes' && (!p || p.state !== 'open')) return reply.status(409).send({ error: 'that practice is not open now', code: 'closed' });
    const ask = await store().practices.answer(req.userId, req.params.id, answer, now);
    if (!ask) return reply.status(404).send({ error: 'no such ask' });
    if (answer !== 'yes' || !p) return reply.send({ ok: true });
    const l = await store().practices.connect(req.userId, ask.practice_user_id, 'link', randomUUID(), now);
    if (l.state === 'ended') return reply.status(409).send({ error: 'this doctor ended the connection', code: 'ended_by_doctor' });
    return reply.send({ connection: { ...linkOut(l, 'patient'), doctor: publicOf(p, await keyOf(p.user_id)) } });
  });

  // Either side ends a connection: what is shared with the doctor stops being listed for them, and nobody can write in it.
  app.post<{ Params: { id: string } }>('/api/connections/:id/end', { preHandler: [requireAuth] }, async (req, reply) => {
    const done = await store().practices.end(req.userId, req.params.id, new Date().toISOString());
    return done ? reply.send({ ok: true }) : reply.status(404).send({ error: 'no such connection' });
  });

  // This side's pin of the other side's key, sealed on its device under its account key (SECURITY.md S-39): what its devices trust.
  app.put<{ Params: { id: string }; Body: { pin?: unknown } }>('/api/connections/:id/pin', { preHandler: [requireAuth] }, async (req, reply) => {
    if (!b64(req.body?.pin, PIN_BYTES)) return reply.status(400).send({ error: 'a sealed pin' });
    const done = await store().practices.pin(req.userId, req.params.id, req.body.pin as string);
    return done ? reply.send({ ok: true }) : reply.status(404).send({ error: 'no such connection' });
  });

  // A share addressed to a doctor the patient is connected with: its key sealed to the doctor's public key. Only the patient's own live share.
  app.post<{ Body: { share_id?: unknown; connection?: unknown; wrapped_key?: unknown; ends_at?: unknown } }>('/api/practice-grants', { preHandler: [requireAuth] }, async (req, reply) => {
    const { share_id: shareId, connection, wrapped_key: wrapped, ends_at: endsAt } = req.body ?? {};
    if (typeof shareId !== 'string' || !SHARE_ID.test(shareId) || typeof connection !== 'string' || !b64(wrapped, WRAPPED_BYTES) || typeof endsAt !== 'string' || Number.isNaN(Date.parse(endsAt))) {
      return reply.status(400).send({ error: 'the link, the connection, the sealed key and the end' });
    }
    const l = await store().practices.link(req.userId, connection);
    if (!l || l.user_id !== req.userId) return reply.status(404).send({ error: 'no such connection' });
    const done = await store().practices.grant(req.userId, { share_id: shareId, practice_user_id: l.practice_user_id, wrapped_key: wrapped as string, ends_at: new Date(endsAt).toISOString(), created_at: new Date().toISOString() });
    return done ? reply.send({ ok: true }) : reply.status(409).send({ error: 'only your own live link, to a doctor you are connected with', code: 'not_yours' });
  });

  app.delete<{ Params: { share: string } }>('/api/practice-grants/:share', { preHandler: [requireAuth] }, async (req, reply) => {
    await store().practices.dropGrant(req.userId, req.params.share);
    return reply.send({ ok: true });
  });

  // ---- The conversation, for both sides ----

  app.get<{ Params: { id: string }; Querystring: { after?: string } }>('/api/connections/:id/messages', { preHandler: [requireAuth] }, async (req, reply) => {
    const after = Number(req.query.after ?? 0);
    const l = await store().practices.link(req.userId, req.params.id);
    if (!l) return reply.status(404).send({ error: 'no such connection' });
    const messages = await store().practices.messages(req.userId, req.params.id, Number.isInteger(after) && after >= 0 ? after : 0);
    return reply.header('Cache-Control', 'no-store').send({ messages: messages.map(m => ({ seq: m.seq, mine: m.user_id === req.userId, body: m.body, at: m.created_at })) });
  });

  app.post<{ Params: { id: string }; Body: { body?: unknown } }>('/api/connections/:id/messages', { preHandler: [requireAuth], config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    if (!b64(req.body?.body, MESSAGE_BYTES)) return reply.status(400).send({ error: 'a sealed message' });
    const s = store();
    const before = await s.practices.link(req.userId, req.params.id);
    const at = new Date().toISOString();
    const seq = await s.practices.post(req.userId, req.params.id, req.body.body as string, at, MESSAGES_A_DAY);
    if (seq === 'too_many') return reply.status(429).send({ error: 'fifty messages a day', code: 'day_limit' });
    if (seq === null || !before) return reply.status(404).send({ error: 'no such open connection' });
    // The other side is mailed when a new turn starts (the last word was theirs, or nothing was said), never with a word of it.
    if (before.last_from !== req.userId) {
      const toDoctor = before.user_id === req.userId;
      const other = await s.users.findById(toDoctor ? before.practice_user_id : before.user_id);
      if (other) mailAfter(other.id, practiceMessageMail(recipientOf(other), toDoctor), 'practice_message');
    }
    return reply.send({ seq, at });
  });

  app.post<{ Params: { id: string } }>('/api/connections/:id/seen', { preHandler: [requireAuth] }, async (req, reply) => {
    await store().practices.seen(req.userId, req.params.id, new Date().toISOString());
    return reply.send({ ok: true });
  });

  // ---- The operator's side: practices that did not open by themselves (support) ----

  app.get('/api/admin/practices', { preHandler: [requireAuth, deskLook] }, async (_req, reply) => {
    const waiting = await store().practices.waiting();
    const users = await Promise.all(waiting.map(p => store().users.findById(p.user_id)));
    return reply.header('Cache-Control', 'no-store').send({
      practices: waiting.map((p, i) => ({
        user_id: p.user_id, email: users[i]?.email ?? null, title: p.title, name: p.name, practises: p.practises, places: p.places,
        register: { body: p.register_body, number: p.register_number, link: p.register_link, found: foundOf(p.register_found), asked: p.register_found !== null, at: p.register_at },
        profile: publicUrl(`/dr/${p.slug}`),
      })),
    });
  });

  app.post<{ Params: { userId: string }; Body: { decision?: unknown; note?: unknown } }>('/api/admin/practices/:userId/decision', { preHandler: [requireAuth, deskChange, requireRecentAuth] }, async (req, reply) => {
    const { decision, note } = req.body ?? {};
    const text = line(note ?? '', 500);
    if ((decision !== 'open' && decision !== 'declined') || text === null || (decision === 'declined' && !text)) return reply.status(400).send({ error: 'open, or declined with the reason the doctor will read' });
    const s = store();
    const at = new Date().toISOString();
    const done = await s.practices.decide(req.params.userId, decision, decision === 'declined' ? text : null, req.userId, at);
    if (!done) return reply.status(404).send({ error: 'no practice waits under that account' });
    await s.staff.log({ at, actor_id: req.userId, subject_id: req.params.userId, kind: `practice_${decision}`, detail: '' });
    const doctor = await s.users.findById(req.params.userId);
    if (doctor) mailAfter(doctor.id, practiceDecisionMail(recipientOf(doctor), decision === 'open', decision === 'declined' ? text : null), 'practice_decision');
    return reply.send({ ok: true });
  });
}
