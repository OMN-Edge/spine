/**
 * The routes a clinic's app calls, described for machines (OpenAPI 3.1): served at `/api/openapi.json` and read by the documentation's MCP server
 * (`apps/mcp.ts`). The guides are the contract (docs/integrations.md, docs/clinic-backbone.md); each operation names the section it is explained in.
 * `openapi.test.ts` fails when a route an app calls is missing here, or one here is not served.
 */
type Schema = Record<string, unknown>;
interface Op { method: 'get' | 'post' | 'put' | 'delete'; path: string; tag: Tag; summary: string; guide: string; params?: Param[]; body?: { type: string; schema: Schema; description?: string }; auth?: 'session' | 'access_token' | 'inbox_token' | 'app_assertion'; ok: string; errors?: Record<string, string> }
interface Param { name: string; in: 'path' | 'query' | 'header'; required?: boolean; description: string; schema?: Schema }
type Tag = 'Sign in with Spine' | 'Visits and links' | 'Clinic backbone' | 'For developers';

const str = (description?: string): Schema => ({ type: 'string', ...(description ? { description } : {}) });
const b64 = (description: string): Schema => ({ type: 'string', pattern: '^[A-Za-z0-9_-]+$', description: `${description} (base64url, no padding)` });
const obj = (properties: Record<string, Schema>, required: string[] = Object.keys(properties)): Schema => ({ type: 'object', properties, required });
const id = (name: string, description: string): Param => ({ name, in: 'path', required: true, description, schema: { type: 'string', pattern: '^[A-Za-z0-9_-]{16,64}$' } });
const INTEGRATIONS = 'integrations';
const BACKBONE = 'clinic-backbone';
const clinic = id('id', 'The clinic’s id.');

export const OPERATIONS: Op[] = [
  // ---- Sign in with Spine (docs/integrations.md, step 2) ----
  { method: 'get', path: '/.well-known/openid-configuration', tag: 'Sign in with Spine', summary: 'What the server supports, for OpenID Connect clients.', guide: `${INTEGRATIONS}#2-signing-a-person-in`, ok: 'The discovery document.' },
  { method: 'get', path: '/connect-app', tag: 'Sign in with Spine', summary: 'The authorization endpoint: a page the person is sent to, which sends them back to `redirect_uri` with a code.', guide: `${INTEGRATIONS}#2-signing-a-person-in`, ok: 'A page, for a browser.',
    params: [
      { name: 'response_type', in: 'query', required: true, description: '`code`.' },
      { name: 'client_id', in: 'query', required: true, description: 'The app’s id.' },
      { name: 'redirect_uri', in: 'query', required: true, description: 'One of the addresses the app registered, exactly.' },
      { name: 'scope', in: 'query', required: true, description: '`openid` and any of `email profile health visits links practice clinic`, separated by spaces.' },
      { name: 'state', in: 'query', description: 'Comes back exactly as sent.' },
      { name: 'nonce', in: 'query', description: 'Comes back in the ID token and the sealed part.' },
      { name: 'code_challenge', in: 'query', required: true, description: 'PKCE challenge.' },
      { name: 'code_challenge_method', in: 'query', required: true, description: '`S256`.' },
      { name: 'spine_doctor', in: 'query', description: 'Optional: a practice’s address, to offer the patient a tick to connect with that doctor.' },
    ] },
  { method: 'post', path: '/api/oauth/token', tag: 'Sign in with Spine', summary: 'Exchanges a code (once, within two minutes) for an ID token, an access token and what the person’s device sealed to the app.', guide: `${INTEGRATIONS}#2-signing-a-person-in`,
    body: { type: 'application/x-www-form-urlencoded', schema: obj({ grant_type: str('`authorization_code`'), code: str(), client_id: str(), redirect_uri: str(), code_verifier: str('The PKCE verifier.'), client_secret: str('For an app registered with one.') }, ['grant_type', 'code', 'client_id', 'redirect_uri', 'code_verifier']) },
    ok: '`{ access_token, token_type, expires_in, scope, id_token, spine_sealed }`.', errors: { 400: '`invalid_request`, `invalid_grant` (the code is spent either way), `unsupported_grant_type`.', 401: '`invalid_client`: no such open app, or the wrong secret.' } },
  { method: 'get', path: '/api/oauth/userinfo', tag: 'Sign in with Spine', auth: 'access_token', summary: 'Who signed in: `sub`, and the email when it was allowed.', guide: `${INTEGRATIONS}#2-signing-a-person-in`, ok: '`{ sub, email?, email_verified? }`.', errors: { 401: 'The token is not good, or the person ended what they allowed.' } },
  { method: 'get', path: '/api/oauth/jwks', tag: 'Sign in with Spine', summary: 'The key the ID tokens are signed with (Ed25519, EdDSA).', guide: `${INTEGRATIONS}#2-signing-a-person-in`, ok: '`{ keys: [<JWK>] }`.' },
  { method: 'get', path: '/app-link', tag: 'Visits and links', summary: 'A page the person is sent to when they book, to give a link to their records for the appointment.', guide: `${INTEGRATIONS}#5-a-link-for-an-appointment-when-it-is-booked`, ok: 'A page; the person comes back to `redirect_uri` with `#spine_link=<reply>&state=…`.',
    params: [
      { name: 'client_id', in: 'query', required: true, description: 'The app’s id.' },
      { name: 'redirect_uri', in: 'query', required: true, description: 'A registered address, exactly.' },
      { name: 'state', in: 'query', description: 'Comes back exactly as sent.' },
      { name: 'starts_at', in: 'query', required: true, description: 'The appointment’s start, ISO 8601 with its zone, within thirty days.' },
      { name: 'ends_at', in: 'query', required: true, description: 'Its end, at most twelve hours after the start.' },
      { name: 'note', in: 'query', description: 'One line, 200 characters at most.' },
    ] },

  // ---- Visits and link requests, through the inbox the person's device made (docs/integrations.md, steps 3, 4 and 6) ----
  { method: 'get', path: '/api/inbox/{id}', tag: 'Visits and links', auth: 'inbox_token', summary: 'Whether the inbox is open, and its key.', guide: `${INTEGRATIONS}#3-is-the-inbox-open`, params: [id('id', 'The inbox’s id.')], ok: '`{ state: "open", public_key }`.', errors: { 404: 'Disconnected by the person, or the wrong token: the two are not told apart.' } },
  { method: 'post', path: '/api/inbox/{id}/deliveries', tag: 'Visits and links', auth: 'inbox_token', summary: 'Sends a visit’s documents and records (what the visit held, read in place of the file), or a request for a link, signed by the app and sealed to the inbox.', guide: `${INTEGRATIONS}#4-sending-a-visit`, params: [id('id', 'The inbox’s id.')],
    body: { type: 'application/json', schema: obj({ body: b64('The signed envelope sealed to the inbox’s key, eight megabytes at most') }) }, ok: '`{ ok: true, id, at }`: `id` names the delivery in the feed when the person’s device takes it in.', errors: { 400: 'Not a sealed body.', 404: 'Disconnected.', 429: '`full`: thirty deliveries or eighty megabytes wait for the person’s device.' } },
  { method: 'get', path: '/api/inbox/{id}/replies', tag: 'Visits and links', auth: 'inbox_token', summary: 'The person’s device’s answers to link requests, each given once.', guide: `${INTEGRATIONS}#6-asking-for-a-link-through-the-inbox`, params: [id('id', 'The inbox’s id.')], ok: '`{ replies: [{ body, at }] }`.', errors: { 404: 'Disconnected.' } },
  { method: 'get', path: '/api/apps/events', tag: 'Visits and links', auth: 'app_assertion', summary: 'What happened that the app cannot learn otherwise: a delivery taken in by the person’s device, an inbox disconnected, all of it ended (or the account deleted), by the person’s `sub`. Oldest first, a hundred at a time, of the last thirty days.', guide: `${INTEGRATIONS}#8-what-happened`,
    params: [{ name: 'after', in: 'query', description: 'The `next` of the previous answer; none for the last thirty days.' }],
    ok: '`{ events: [{ id, kind: "taken" | "inbox_ended" | "ended", sub, inbox, delivery?, at }], next, more }`.', errors: { 400: '`after` is not a `next` Spine gave.', 401: '`invalid_client`: no such open app, or the assertion is not good (its key, `aud`, `exp`, or a `jti` already used).' } },

  // ---- The clinic backbone (docs/clinic-backbone.md) ----
  { method: 'post', path: '/api/backbone/sessions', tag: 'Clinic backbone', summary: 'A session of twelve hours, from an access token with the `clinic` scope.', guide: `${BACKBONE}#1-a-session`, body: { type: 'application/json', schema: obj({ access_token: str() }) }, ok: '`{ session, expires_at }`.', errors: { 401: '`token`: not an access token of an open app with the clinic scope.' } },
  { method: 'get', path: '/api/backbone/clinics', tag: 'Clinic backbone', auth: 'session', summary: 'The clinics the person is in through this app, each with `me`.', guide: `${BACKBONE}#1-a-session`, ok: '`{ clinics: [...] }`.' },
  { method: 'post', path: '/api/backbone/clinics', tag: 'Clinic backbone', auth: 'session', summary: 'Sets a clinic up, with the keys the owner’s device made.', guide: `${BACKBONE}#2-setting-a-clinic-up`,
    body: { type: 'application/json', schema: obj({ name: str(), public_key: b64('The owner’s X25519 public key'), wrapped: b64('The clinic’s key sealed to it'), recovery_key: b64('The recovery key pair’s public half'), recovery_wrapped: b64('The clinic’s key sealed to it'), access: { type: 'string', enum: ['everyone', 'care_team_and_admins', 'care_team'], description: 'Who opens a patient’s care file; `care_team_and_admins` unless set.' } }, ['name', 'public_key', 'wrapped', 'recovery_key', 'recovery_wrapped']) }, ok: '`{ clinic, member }`.', errors: { 409: '`too_many`: five clinics for each owner.' } },
  { method: 'get', path: '/api/backbone/clinics/{id}', tag: 'Clinic backbone', auth: 'session', summary: 'The clinic (with `access`), `me`, the keys sealed to this member, `members` with their roles and public keys; `recovery` for the owner.', guide: `${BACKBONE}#2-setting-a-clinic-up`, params: [clinic], ok: 'The clinic’s view.' },
  { method: 'post', path: '/api/backbone/clinics/{id}/invites', tag: 'Clinic backbone', auth: 'session', summary: 'An invitation, good once for a week (owner or admin; only the owner invites an admin).', guide: `${BACKBONE}#5-people`, params: [clinic], body: { type: 'application/json', schema: obj({ role: { type: 'string', enum: ['doctor', 'desk', 'admin'] } }) }, ok: '`{ code, expires_at }`.' },
  { method: 'post', path: '/api/backbone/invites/accept', tag: 'Clinic backbone', auth: 'session', summary: 'Joins a clinic by an invitation, with a key pair the person’s device made.', guide: `${BACKBONE}#5-people`, body: { type: 'application/json', schema: obj({ code: str(), public_key: b64('X25519 public key') }) }, ok: '`{ clinic, me }`.', errors: { 404: 'No such invitation, it ended, or another app’s clinic.' } },
  { method: 'put', path: '/api/backbone/clinics/{id}/members/{mid}/keys', tag: 'Clinic backbone', auth: 'session', summary: 'Seals a version of the clinic’s key to a member (never replaces one).', guide: `${BACKBONE}#5-people`, params: [clinic, id('mid', 'The member’s id.')], body: { type: 'application/json', schema: obj({ version: { type: 'integer', minimum: 1 }, wrapped: b64('The key sealed to the member') }) }, ok: '`{ ok: true }`.', errors: { 409: '`has_key`.' } },
  { method: 'delete', path: '/api/backbone/clinics/{id}/members/{mid}', tag: 'Clinic backbone', auth: 'session', summary: 'Removes a member; make a new key version at once.', guide: `${BACKBONE}#7-removing-someone`, params: [clinic, id('mid', 'The member’s id.')], ok: '`{ ok: true, rotate: true }`.' },
  { method: 'post', path: '/api/backbone/clinics/{id}/keys', tag: 'Clinic backbone', auth: 'session', summary: 'A new version of the clinic’s key, sealed to every active member and to the recovery key.', guide: `${BACKBONE}#7-removing-someone`, params: [clinic],
    body: { type: 'application/json', schema: obj({ version: { type: 'integer' }, wrapped: { type: 'array', items: obj({ member_id: str(), wrapped: b64('The key sealed to the member') }) }, recovery_wrapped: b64('The key sealed to the recovery key’s public half') }) }, ok: '`{ ok: true, key_version }`.', errors: { 409: '`stale` or `members`.' } },
  { method: 'put', path: '/api/backbone/clinics/{id}/me/key', tag: 'Clinic backbone', auth: 'session', summary: 'The owner’s new device, after every other was lost: every version sealed to a new key pair.', guide: `${BACKBONE}#8-when-every-device-is-lost`, params: [clinic],
    body: { type: 'application/json', schema: obj({ public_key: b64('X25519 public key'), wrapped: { type: 'array', items: obj({ version: { type: 'integer' }, wrapped: b64('The key sealed to it') }) } }) }, ok: '`{ ok: true }`.' },
  { method: 'put', path: '/api/backbone/clinics/{id}/access', tag: 'Clinic backbone', auth: 'session', summary: 'Who opens a patient’s care file (the owner).', guide: `${BACKBONE}#4-care-files-and-who-opens-them`, params: [clinic], body: { type: 'application/json', schema: obj({ access: { type: 'string', enum: ['everyone', 'care_team_and_admins', 'care_team'] } }) }, ok: '`{ ok: true, access }`.', errors: { 409: '`care_files`: a clinic with care files cannot open them to everyone.' } },
  { method: 'post', path: '/api/backbone/clinics/{id}/files', tag: 'Clinic backbone', auth: 'session', summary: 'Makes a patient’s care file, with its care team and its own key sealed to each who opens it and to the recovery key.', guide: `${BACKBONE}#4-care-files-and-who-opens-them`, params: [clinic],
    body: { type: 'application/json', schema: obj({ care_team: { type: 'array', items: str('A member’s id') }, keys: { type: 'array', items: obj({ member_id: str(), wrapped: b64('The file’s key sealed to the member') }) }, recovery_wrapped: b64('The file’s key sealed to the recovery key’s public half') }) }, ok: '`{ file: { file_id, kind, key_version, stale } }`: the id is Spine’s, random; made by someone who does not open it, it starts stale.', errors: { 400: '`care_team`: someone who cannot be on one (the desk), or nobody would open it.', 409: '`everyone`, or `members` (with `openers`: whom the key must be sealed to).' } },
  { method: 'get', path: '/api/backbone/clinics/{id}/files/{file}', tag: 'Clinic backbone', auth: 'session', summary: 'A file and what this member may do with it; for one who opens it, its care team, the file’s keys sealed to them, and who opens it with no key yet; `care_team` and `recovery` for the owner. Logged.', guide: `${BACKBONE}#4-care-files-and-who-opens-them`, params: [clinic, { name: 'file', in: 'path', required: true, description: 'The file id.' }], ok: '`{ file, access, care_team, keys, missing, until? }`.' },
  { method: 'put', path: '/api/backbone/clinics/{id}/files/{file}/members/{mid}', tag: 'Clinic backbone', auth: 'session', summary: 'Seals every version of a care file’s key to a member, putting them on its care team if they were not (never the desk).', guide: `${BACKBONE}#4-care-files-and-who-opens-them`, params: [clinic, { name: 'file', in: 'path', required: true, description: 'The file id.' }, id('mid', 'The member’s id.')],
    body: { type: 'application/json', schema: obj({ keys: { type: 'array', items: obj({ version: { type: 'integer' }, wrapped: b64('That version sealed to the member') }) } }) }, ok: '`{ ok: true }`.', errors: { 403: '`desk`: the front desk asks instead.', 409: '`rotate`, or `has_key`: they hold every version already.' } },
  { method: 'delete', path: '/api/backbone/clinics/{id}/files/{file}/members/{mid}', tag: 'Clinic backbone', auth: 'session', summary: 'Takes a member off a care file’s care team; make a new version of its key at once.', guide: `${BACKBONE}#4-care-files-and-who-opens-them`, params: [clinic, { name: 'file', in: 'path', required: true, description: 'The file id.' }, id('mid', 'The member’s id.')], ok: '`{ ok: true, rotate: true }`.', errors: { 409: '`last`: nobody would open it.' } },
  { method: 'post', path: '/api/backbone/clinics/{id}/files/{file}/keys', tag: 'Clinic backbone', auth: 'session', summary: 'A new version of a care file’s key, sealed to exactly those who open it and to the recovery key.', guide: `${BACKBONE}#4-care-files-and-who-opens-them`, params: [clinic, { name: 'file', in: 'path', required: true, description: 'The file id.' }],
    body: { type: 'application/json', schema: obj({ version: { type: 'integer' }, keys: { type: 'array', items: obj({ member_id: str(), wrapped: b64('The key sealed to the member') }) }, recovery_wrapped: b64('The key sealed to the recovery key’s public half') }) }, ok: '`{ ok: true, key_version }`.', errors: { 409: '`stale`, `members` (with `openers`), or `versions`: 200 at most.' } },
  { method: 'post', path: '/api/backbone/clinics/{id}/files/{file}/asks', tag: 'Clinic backbone', auth: 'session', summary: 'Asks to open a care file this member does not open, for some hours.', guide: `${BACKBONE}#4-care-files-and-who-opens-them`, params: [clinic, { name: 'file', in: 'path', required: true, description: 'The file id.' }], ok: '`{ ask: { id, file_id, state, created_at } }`.', errors: { 409: '`open`: they open it already.' } },
  { method: 'get', path: '/api/backbone/clinics/{id}/asks', tag: 'Clinic backbone', auth: 'session', summary: 'The asks waiting on files whose key this member holds, and their own asks of the last day.', guide: `${BACKBONE}#4-care-files-and-who-opens-them`, params: [clinic], ok: '`{ waiting: [...], mine: [...] }`.' },
  { method: 'post', path: '/api/backbone/clinics/{id}/asks/{aid}/give', tag: 'Clinic backbone', auth: 'session', summary: 'Gives an ask: every version of the file’s key sealed to the one who asked, readable for 1 to 12 hours.', guide: `${BACKBONE}#4-care-files-and-who-opens-them`, params: [clinic, id('aid', 'The ask’s id.')],
    body: { type: 'application/json', schema: obj({ hours: { type: 'integer', minimum: 1, maximum: 12 }, keys: { type: 'array', items: obj({ version: { type: 'integer' }, wrapped: b64('That version sealed to the one who asked') }) } }) }, ok: '`{ ok: true, until }`.' },
  { method: 'post', path: '/api/backbone/clinics/{id}/asks/{aid}/decline', tag: 'Clinic backbone', auth: 'session', summary: 'Declines an ask.', guide: `${BACKBONE}#4-care-files-and-who-opens-them`, params: [clinic, id('aid', 'The ask’s id.')], ok: '`{ ok: true }`.' },
  { method: 'post', path: '/api/backbone/clinics/{id}/files/{file}/records', tag: 'Clinic backbone', auth: 'session', summary: 'Keeps a sealed record in a file (a new version; nothing is overwritten).', guide: `${BACKBONE}#3-records`,
    params: [clinic, { name: 'file', in: 'path', required: true, description: 'The app’s file id, 1 to 64 of `A-Za-z0-9_-`.' }, { name: 'X-Key-Version', in: 'header', required: true, description: 'The version of the key it is sealed with: the clinic’s for a shared file, the latest of the file’s own for a care file.' }],
    body: { type: 'application/octet-stream', schema: { type: 'string', format: 'binary' }, description: '`nonce || crypto_secretbox_easy(...)`, 20 MB at most.' }, ok: '`{ record: { id, file_id, key_version, size, created_at } }`.', errors: { 400: '`version`: not the care file’s latest key.', 403: '`ask`: a care file this member does not write.', 409: '`rotate`: the care file waits for a new version of its key.', 413: '`full`: the clinic holds all it may.', 507: '`storage_low`.' } },
  { method: 'get', path: '/api/backbone/clinics/{id}/files', tag: 'Clinic backbone', auth: 'session', summary: 'The files this member opens (shared ones, and the care files they are on or were given), 200 at a time in order.', guide: `${BACKBONE}#3-records`, params: [clinic, { name: 'after', in: 'query', description: 'The last file id of the page before.' }], ok: '`{ files: [{ file_id, kind, key_version, stale, records, state_id, updated_at }] }`: `state_id` is the file’s current state, null when it has none.' },
  { method: 'get', path: '/api/backbone/clinics/{id}/files/{file}/records', tag: 'Clinic backbone', auth: 'session', summary: 'A file’s records (its states apart), newest first, 500 at a time.', guide: `${BACKBONE}#3-records`, params: [clinic, { name: 'file', in: 'path', required: true, description: 'The file id.' }, { name: 'before', in: 'query', description: 'A time: records written before it.' }], ok: '`{ records: [...] }`.', errors: { 403: '`ask`: a care file this member does not open.' } },
  { method: 'get', path: '/api/backbone/clinics/{id}/records/{rid}', tag: 'Clinic backbone', auth: 'session', summary: 'A record’s sealed bytes, with `X-Key-Version`.', guide: `${BACKBONE}#3-records`, params: [clinic, id('rid', 'The record’s id.')], ok: 'The sealed bytes (`application/octet-stream`).', errors: { 403: '`ask`: a care file this member does not open.' } },
  { method: 'put', path: '/api/backbone/clinics/{id}/files/{file}/state', tag: 'Clinic backbone', auth: 'session', summary: 'Replaces the file’s current state, sealed as a record is: one call to read it back whole. The one it replaces stays as its history.', guide: `${BACKBONE}#3-records`,
    params: [clinic, { name: 'file', in: 'path', required: true, description: 'The file id.' }, { name: 'X-Key-Version', in: 'header', required: true, description: 'As for a record.' }, { name: 'X-Replaces', in: 'header', required: true, description: 'The id of the state this one replaces, as read (`X-State-Id`), or `none` for the first.' }],
    body: { type: 'application/octet-stream', schema: { type: 'string', format: 'binary' }, description: '`nonce || crypto_secretbox_easy(...)`, 256 KB at most.' }, ok: '`{ state: { id, file_id, key_version, size, created_at } }`.', errors: { 400: '`replaces`, or `version` as for a record.', 403: '`ask`.', 409: '`changed`: someone saved a newer state (`state_id`): read it, then save over it; or `rotate` as for a record.', 413: '`too_big` or `full`.', 507: '`storage_low`.' } },
  { method: 'get', path: '/api/backbone/clinics/{id}/files/{file}/state', tag: 'Clinic backbone', auth: 'session', summary: 'The file’s current state: its sealed bytes, with `X-Key-Version` and `X-State-Id`.', guide: `${BACKBONE}#3-records`, params: [clinic, { name: 'file', in: 'path', required: true, description: 'The file id.' }], ok: 'The sealed bytes (`application/octet-stream`).', errors: { 403: '`ask`: a care file this member does not open.', 404: '`none`: no state yet.' } },
  { method: 'get', path: '/api/backbone/clinics/{id}/files/{file}/states', tag: 'Clinic backbone', auth: 'session', summary: 'Every state the file has had, the current one first, 500 at a time; each is read as a record.', guide: `${BACKBONE}#3-records`, params: [clinic, { name: 'file', in: 'path', required: true, description: 'The file id.' }, { name: 'before', in: 'query', description: 'A time: states saved before it.' }], ok: '`{ states: [{ id, key_version, size, created_by, created_at }] }`.', errors: { 403: '`ask`: a care file this member does not open.' } },
  { method: 'get', path: '/api/backbone/clinics/{id}/log', tag: 'Clinic backbone', auth: 'session', summary: 'Who did what, newest first, 200 at a time (owner and admins).', guide: `${BACKBONE}#6-the-log`, params: [clinic, { name: 'before', in: 'query', description: 'A time.' }], ok: '`{ log: [...] }`.' },

  // ---- For developers ----
  { method: 'get', path: '/api/openapi.json', tag: 'For developers', summary: 'This description.', guide: `${INTEGRATIONS}#for-developers`, ok: 'OpenAPI 3.1.' },
  { method: 'get', path: '/api/developer-guides/{name}', tag: 'For developers', summary: 'A guide, as Markdown.', guide: `${INTEGRATIONS}#for-developers`, params: [{ name: 'name', in: 'path', required: true, description: '`integrations` or `clinic-backbone`.' }], ok: '`{ name, title, markdown }`.' },
  { method: 'post', path: '/api/mcp', tag: 'For developers', summary: 'The documentation as an MCP server (Streamable HTTP, JSON answers): tools to list routes, read one, read and search the guides.', guide: `${INTEGRATIONS}#for-developers`, body: { type: 'application/json', schema: { type: 'object', description: 'A JSON-RPC 2.0 message.' } }, ok: 'A JSON-RPC answer; 202 for a notification.' },
];

const SECURITY: Record<NonNullable<Op['auth']>, string> = { session: 'backboneSession', access_token: 'accessToken', inbox_token: 'inboxToken', app_assertion: 'appAssertion' };

/** The description, with the server's own address. */
export function openApi(server: string, version: string): Record<string, unknown> {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const op of OPERATIONS) {
    const responses: Record<string, unknown> = { 200: { description: op.ok } };
    for (const [status, description] of Object.entries(op.errors ?? {})) responses[status] = { description };
    (paths[op.path] ??= {})[op.method] = {
      tags: [op.tag], summary: op.summary, operationId: `${op.method}${op.path.replace(/[^A-Za-z0-9]+(.)?/g, (_m, c: string | undefined) => (c ?? '').toUpperCase())}`,
      externalDocs: { description: 'The guide', url: `${server}/developers/${op.guide}` },
      ...(op.params ? { parameters: op.params.map(p => ({ name: p.name, in: p.in, required: p.required ?? false, description: p.description, schema: p.schema ?? { type: 'string' } })) } : {}),
      ...(op.body ? { requestBody: { required: true, ...(op.body.description ? { description: op.body.description } : {}), content: { [op.body.type]: { schema: op.body.schema } } } } : {}),
      ...(op.auth ? { security: [{ [SECURITY[op.auth]]: [] }] } : {}),
      responses,
    };
  }
  return {
    openapi: '3.1.0',
    info: { title: 'Spine for clinic apps', version, description: 'The routes a clinic’s app calls: Sign in with Spine, visits and appointment links, and the clinic backbone. Every byte string is base64url without padding; what is sealed, Spine cannot read. The guides are the contract.' },
    servers: [{ url: server }],
    tags: (['Sign in with Spine', 'Visits and links', 'Clinic backbone', 'For developers'] as Tag[]).map(name => ({ name })),
    components: { securitySchemes: {
      accessToken: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT (at+jwt), ten minutes', description: 'From the token endpoint.' },
      inboxToken: { type: 'http', scheme: 'bearer', description: 'The inbox’s token, from what the person’s device sealed to the app.' },
      backboneSession: { type: 'http', scheme: 'bearer', description: 'A backbone session, from `POST /api/backbone/sessions`.' },
      appAssertion: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT (EdDSA), five minutes, good once', description: 'Made by the app: `iss` and `sub` its `client_id`, `aud` the route’s address, a `jti` of its own, signed with its signing key.' },
    } },
    paths,
  };
}
