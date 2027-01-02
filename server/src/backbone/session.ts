import type { FastifyRequest } from 'fastify';
import { getAccountsStore } from 'spine-core/store/index.js';
import type { ClinicAppRecord, ClinicPerson } from 'spine-core/store/types.js';
import { pathOf, proofKey } from '../apps/dpop.js';
import { hashOf } from '../apps/tokens.js';

/** Changing how one signs in, the key a clinic seals to, its printed recovery key or its owner asks for a sign-in this recent: a page left open, or a session copied with its key, is not enough. */
export const RECENT_MS = 10 * 60_000;
export const RECENT = { error: 'sign in again first: this changes how you sign in, or who can open your clinic', code: 'recent' };

export interface PersonSession { person: ClinicPerson; app: ClinicAppRecord; tokenHash: string; jkt: string; signedInAt: string }

/**
 * The session a request of a clinic app's page carries (SECURITY.md **M-62**), or null: its token, a proof by the key it was made with (DPoP, so one copied elsewhere opens nothing), a person
 * who has not begun again since, and an app that is open. An app waiting for a person after a change keeps its clinics, so they are not cut off by an edit; one closed is not.
 */
export async function personSession(req: FastifyRequest): Promise<PersonSession | null> {
  const m = typeof req.headers.authorization === 'string' ? /^DPoP ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization) : null;
  if (!m) return null;
  const s = await getAccountsStore().clinicPeople.session(hashOf(m[1]), new Date().toISOString());
  if (!s || (await proofKey(req.headers.dpop, req.method, pathOf(req), m[1])) !== s.jkt) return null;
  const app = await getAccountsStore().apps.byId(s.person.app_id);
  return app && (app.state === 'open' || app.state === 'review') ? { person: s.person, app, tokenHash: hashOf(m[1]), jkt: s.jkt, signedInAt: s.created_at } : null;
}
export const isRecent = (signedInAt: string, now = Date.now()): boolean => now - Date.parse(signedInAt) <= RECENT_MS;
