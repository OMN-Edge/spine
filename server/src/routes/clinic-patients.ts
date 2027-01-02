import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { getAccountsStore } from 'spine-core/store/index.js';
import type { ClinicPatientWay, NewClinicPatientWay } from 'spine-core/store/types.js';
import { appOfAssertion } from '../apps/assertion.js';
import { serverMac } from '../config.js';
import { hashPassword, verifyPassword } from '../identity/index.js';
import { windowCounter, type WindowLimit } from '../rate-limit.js';
import { AUTH_VALUE, parseKdfParams, sealed } from '../vault-keys.js';

/**
 * How a patient of a clinic's app opens their copies with a passkey or a password and no Spine account (docs/clinic-backbone.md, step 10; SECURITY.md **M-62**). The app signs its patient in
 * as it does, and its server opens a session here for that patient's page, naming them by a random id alone: no name, no address, no clinic and no copy. The page makes the patient's secret,
 * which their key for the copies comes from, and keeps it here sealed by each way they open it. A passkey's seal is given as it is, since only the passkey's own output opens it; a
 * password's is given for the right derived value alone, a few tries at a time, so that whoever holds a session, the app's server among them, cannot try passwords at home. Spine never sees
 * the key's public half either: the page tells it to the app, so there is no answer of Spine's in which another key could stand.
 */
const PATIENT = /^[A-Za-z0-9_-]{43}$/;
const WAY = /^[A-Za-z0-9_-]{16,1400}$/;
const TRANSPORTS = ['ble', 'cable', 'hybrid', 'internal', 'nfc', 'smart-card', 'usb'];
const MINUTE = 60_000;
const SESSION_MS = 2 * 3_600_000;
const MAX_WAYS = 10;
/** Sessions one app may open, as for its drop boxes. */
const SESSIONS_PER_APP: WindowLimit = { max: 600, windowMs: MINUTE };
/** Passwords tried for one patient: soon, and over a day. */
const TRIES: WindowLimit = { max: 10, windowMs: 15 * MINUTE };
const TRIES_A_DAY: WindowLimit = { max: 50, windowMs: 24 * 60 * MINUTE };
const CALLS: WindowLimit = { max: 60, windowMs: MINUTE };
const REFUSALS: WindowLimit = { max: 60, windowMs: MINUTE };

declare module 'fastify' {
  interface FastifyRequest { clinicPatient?: { id: string; appId: string; version: number } }
}
type Body = Record<string, unknown>;

/** A session the app's server was given for one patient's page: signed by this server and kept nowhere, for two hours. */
const macOf = (appId: string, patient: string, version: string, until: string) => serverMac(['clinic-patient', appId, patient, version, until]);
export const patientSession = (appId: string, patient: string, version: number, until: number): string => `${appId}.${patient}.${version}.${until}.${macOf(appId, patient, String(version), String(until)).toString('base64url')}`;
export function patientOf(value: string, now = Date.now()): { appId: string; id: string; version: number } | null {
  const m = /^([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})\.(\d{1,9})\.(\d{13})\.([A-Za-z0-9_-]{43})$/.exec(value);
  if (!m || Number(m[4]) <= now) return null;
  const given = Buffer.from(m[5]!, 'base64url'), right = macOf(m[1]!, m[2]!, m[3]!, m[4]!);
  return given.length === right.length && timingSafeEqual(given, right) ? { appId: m[1]!, id: m[2]!, version: Number(m[3]) } : null;
}

/** A way as the patient's page reads it. A password's seal is asked for apart, with its value (`open`). */
const wayOut = (w: ClinicPatientWay) => ({
  id: w.id, kind: w.kind, created_at: w.created_at, last_used_at: w.last_used_at,
  ...(w.kind === 'passkey' ? { transports: w.transports, wrapped: w.wrapped } : { kdf_salt: w.kdf_salt, kdf_params: JSON.parse(w.kdf_params!) as unknown }),
});

export async function clinicPatientRoutes(app: FastifyInstance): Promise<void> {
  const store = () => getAccountsStore();
  const sessions = windowCounter('patient sessions of an app'), refusals = windowCounter('patient refused calls'), calls = windowCounter('patient session calls');
  const tries = windowCounter('patient password tries'), triesADay = windowCounter('patient password tries a day');
  const perSource = { config: { rateLimit: { max: 600, timeWindow: '1 minute' } } };

  app.addHook('onRequest', async (_req, reply) => { reply.header('Access-Control-Allow-Origin', '*').header('Cache-Control', 'no-store'); });
  const invalid = (reply: FastifyReply, error: string) => reply.status(400).send({ error, code: 'invalid' });
  const limited = (reply: FastifyReply) => reply.status(429).send({ error: 'too many requests, try again later', code: 'rate_limited' });
  const notApp = (reply: FastifyReply) => reply.status(401).header('WWW-Authenticate', 'Bearer error="invalid_client"').send({ error: 'an assertion of an open app, signed with its key', code: 'invalid_client' });

  // ---- The app's server, with its own assertion ----

  // A session for the page of the patient the app signed in. Without `patient`, for one who has no id yet: the app keeps the id it is given before the page has the session.
  app.post<{ Body: Body | undefined }>('/api/backbone/patients/sessions', perSource, async (req, reply) => {
    const a = await appOfAssertion(req, '/api/backbone/patients/sessions');
    if (!a) return notApp(reply);
    const asked = req.body?.patient;
    if (asked !== undefined && (typeof asked !== 'string' || !PATIENT.test(asked))) return invalid(reply, 'patient: the id Spine gave for them');
    const there = typeof asked === 'string' ? await store().clinicPatients.byId(asked) : null;
    if (there && there.app_id !== a.id) return reply.status(404).send({ error: 'no such patient of this app', code: 'not_found' });
    if (await sessions.over(`app:${a.id}`, SESSIONS_PER_APP)) return limited(reply);
    const patient = typeof asked === 'string' ? asked : randomBytes(32).toString('base64url'), until = Date.now() + SESSION_MS;
    return reply.send({ patient, session: patientSession(a.id, patient, there?.version ?? 0, until), expires_at: new Date(until).toISOString(), version: there?.version ?? 0 });
  });

  // Forgets how a patient opens their copies, as when they leave the app. Their copies are the clinic's to end.
  app.delete<{ Params: { patient: string } }>('/api/backbone/patients/:patient', perSource, async (req, reply) => {
    const a = await appOfAssertion(req, `/api/backbone/patients/${req.params.patient}`);
    if (!a) return notApp(reply);
    if (!PATIENT.test(req.params.patient) || !(await store().clinicPatients.erase(a.id, req.params.patient))) return reply.status(404).send({ error: 'no such patient of this app', code: 'not_found' });
    return reply.send({ ok: true });
  });

  // ---- The patient's page, with that session ----

  const page = async (req: FastifyRequest, reply: FastifyReply) => {
    const m = typeof req.headers.authorization === 'string' ? /^Bearer (\S{1,200})$/.exec(req.headers.authorization) : null;
    const s = m ? patientOf(m[1]!) : null;
    if (!s || (await store().apps.byId(s.appId))?.state !== 'open') {
      if (await refusals.over(`ip:${req.ip}`, REFUSALS)) return limited(reply);
      return reply.status(401).send({ error: 'ask the app for a new session', code: 'session' });
    }
    if (await calls.over(s.id, CALLS)) return limited(reply);
    req.clinicPatient = s;
  };

  /** A way in as the page sends it, checked; or what is wrong with it. A passkey is not asked to prove itself: what it guards here opens with its own output and with nothing else. */
  const wayFrom = async (v: unknown): Promise<NewClinicPatientWay | string> => {
    const w = (v && typeof v === 'object' ? v : {}) as Body, created_at = new Date().toISOString();
    if (!sealed(w.wrapped, 96, 96)) return 'wrapped: the patient’s secret, sealed by this way in';
    if (w.kind === 'password') {
      const params = parseKdfParams(w.kdf_params);
      if (typeof w.auth !== 'string' || !AUTH_VALUE.test(w.auth) || !sealed(w.kdf_salt, 22, 22) || !params) return 'auth, kdf_salt and kdf_params: what the page made from the password, never the password';
      return { id: randomBytes(16).toString('base64url'), kind: 'password', wrapped: w.wrapped, transports: null, auth_hash: await hashPassword(w.auth), kdf_salt: w.kdf_salt, kdf_params: JSON.stringify(params), created_at };
    }
    if (w.kind !== 'passkey' || typeof w.id !== 'string' || !WAY.test(w.id)) return 'kind: passkey, with its credential’s id, or password';
    const transports = Array.isArray(w.transports) ? TRANSPORTS.filter(t => (w.transports as unknown[]).includes(t)) : null;
    return { id: w.id, kind: 'passkey', wrapped: w.wrapped, transports, auth_hash: null, kdf_salt: null, kdf_params: null, created_at };
  };
  const mine = async (id: string) => ({ version: (await store().clinicPatients.byId(id))?.version ?? 0, ways: (await store().clinicPatients.ways(id)).map(wayOut) });

  app.get('/api/backbone/patients/me', { onRequest: page, ...perSource }, async (req, reply) => reply.send(await mine(req.clinicPatient!.id)));

  // A password's seal, for the value the page made from the password. Every try counts, right or wrong.
  app.post<{ Body: Body | undefined }>('/api/backbone/patients/me/open', { onRequest: page, ...perSource }, async (req, reply) => {
    const { id } = req.clinicPatient!, auth = req.body?.auth;
    if (typeof auth !== 'string' || !AUTH_VALUE.test(auth)) return invalid(reply, 'auth: what the page made from the password');
    if ((await tries.over(id, TRIES)) || (await triesADay.over(id, TRIES_A_DAY))) return limited(reply);
    const way = (await store().clinicPatients.ways(id)).find(w => w.kind === 'password');
    if (!way || !(await verifyPassword(way.auth_hash!, auth))) return reply.status(401).send({ error: 'that password is not right', code: 'password' });
    await store().clinicPatients.touchWay(id, way.id, new Date().toISOString());
    return reply.send({ wrapped: way.wrapped });
  });

  // The patient's first secret (`replaces` 0), or a new one in place of the one they lost every way to (`replaces` its version): every earlier way ends.
  app.put<{ Body: Body | undefined }>('/api/backbone/patients/me', { onRequest: page, ...perSource }, async (req, reply) => {
    const { id, appId, version: seen } = req.clinicPatient!, from = req.body?.replaces;
    if (!Number.isSafeInteger(from) || (from as number) < 0) return invalid(reply, 'replaces: the version this takes the place of, 0 for the first');
    // A session opened when there was a key makes no first one: the app forgot this patient since, and a page still open does not bring them back.
    if (from === 0 && seen > 0) return reply.status(409).send({ error: 'this patient had a key when this session was opened: ask the app for a new one', code: 'changed', version: (await store().clinicPatients.byId(id))?.version ?? 0 });
    const way = await wayFrom(req.body?.way);
    if (typeof way === 'string') return invalid(reply, way);
    if (!(await store().clinicPatients.begin(appId, id, from as number, way))) return reply.status(409).send({ error: 'this patient has another key by now: read it again', code: 'changed', version: (await store().clinicPatients.byId(id))?.version ?? 0 });
    return reply.send(await mine(id));
  });

  app.post<{ Body: Body | undefined }>('/api/backbone/patients/me/ways', { onRequest: page, ...perSource }, async (req, reply) => {
    const { id } = req.clinicPatient!, version = req.body?.version;
    if (!Number.isSafeInteger(version) || (version as number) < 1) return invalid(reply, 'version: of the secret this way seals');
    const way = await wayFrom(req.body?.way);
    if (typeof way === 'string') return invalid(reply, way);
    if (!(await store().clinicPatients.addWay(id, version as number, way, MAX_WAYS))) {
      const now = await mine(id);
      return now.version === version && now.ways.length >= MAX_WAYS ? reply.status(409).send({ error: `${MAX_WAYS} ways at most`, code: 'too_many' })
        : reply.status(409).send({ error: 'this passkey is there already, or the patient has another key by now', code: 'changed', version: now.version });
    }
    return reply.send(await mine(id));
  });

  app.delete<{ Params: { way: string } }>('/api/backbone/patients/me/ways/:way', { onRequest: page, ...perSource }, async (req, reply) => {
    const { id } = req.clinicPatient!;
    const there = (await store().clinicPatients.ways(id)).some(w => w.id === req.params.way);
    if (!there) return reply.status(404).send({ error: 'no such way in', code: 'not_found' });
    if (!(await store().clinicPatients.removeWay(id, req.params.way))) return reply.status(409).send({ error: 'the last way in stays: add another first', code: 'last' });
    return reply.send(await mine(id));
  });
}
