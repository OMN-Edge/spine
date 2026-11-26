import { z } from 'zod';

/**
 * The relay's receipt for a translation (SECURITY.md M-56, T-71): what it signs so that a translation a share's reader caused can be kept and
 * used again, by the next reader and by the owner's device, without anyone being able to plant words the model did not give for exactly that text.
 *
 * The relay signs, with a key only it holds (`SPINE_RELAY_RECEIPT_KEY`, Ed25519), the task, the model the request named, the model that
 * answered, whose pass it was (`share:<id>`, or an account), the time, and two digests: of the request (the task, the model, each message's
 * kind and text) and of the result. Each digest is salted with a random value the device sent with the call (`x-spine-salt`), so whoever stores
 * a receipt cannot guess a short text (one allergy) from its digest. The public half is in the server's settings and handed to devices and
 * readers (`SPINE_RECEIPT_KEYS`); the server never signs. Whoever uses a kept translation rebuilds the request from its own copy of the text and
 * checks both digests and the signature (`checkReceipt`); anything that does not match is translated again, as it would have been.
 */
export const RECEIPT_TASKS = ['translation', 'titles'] as const;
export type ReceiptTask = typeof RECEIPT_TASKS[number];

/** A salt as a device sends it: 16 to 64 base64url characters (the device sends 22, 128 random bits). */
export const SALT = /^[A-Za-z0-9_-]{16,64}$/;

export const receiptSchema = z.object({
  v: z.literal(1),
  /** The key it was signed with, by its id (`keyId`), so a key can be changed with the old one still accepted for a while. */
  key: z.string().regex(/^[0-9a-f]{16}$/),
  task: z.enum(RECEIPT_TASKS),
  /** The model the request named (null: the relay's default); part of the request's digest. */
  model: z.string().max(200).nullable(),
  /** The model that answered. */
  answered: z.string().max(200).nullable(),
  /** Whose pass the call was made with: `share:<id>` or an account's id. */
  subject: z.string().min(1).max(200),
  at: z.number().int().nonnegative(),
  request: z.string().regex(/^[0-9a-f]{64}$/),
  result: z.string().regex(/^[0-9a-f]{64}$/),
  sig: z.string().regex(/^[A-Za-z0-9_-]{86}$/),
}).strict();
export type Receipt = z.infer<typeof receiptSchema>;

/** One JSON for a value whatever order its keys were written in: keys sorted, and what JSON drops (undefined) dropped first. */
export function canonical(value: unknown): string {
  const sorted = (v: unknown): unknown =>
    Array.isArray(v) ? v.map(sorted)
      : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sorted((v as Record<string, unknown>)[k])]))
        : v;
  return JSON.stringify(sorted(JSON.parse(JSON.stringify(value ?? null))));
}

/** SHA-256 as hex, with WebCrypto: the relay and the server register no hashing of their own (`digest.ts`), and every process has this. */
async function sha256(text: string): Promise<string> {
  const hash = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return Array.from(hash, b => b.toString(16).padStart(2, '0')).join('');
}

/** A digest of a value under the call's salt. */
export const saltedDigest = (salt: string, value: unknown): Promise<string> => sha256(`spine/v1/receipt-digest\n${salt}\n${canonical(value)}`);

/** What a request is, for its digest: the task, the model it named, and each message's kind and text, as the relay receives them. */
export const requestOf = (task: string, model: string | null | undefined, messages: Array<{ type: string; content: unknown }>) =>
  ({ task, model: model ?? null, messages: messages.map(m => ({ type: m.type, content: m.content })) });

/** The words that are signed. */
export const receiptMessage = (r: Omit<Receipt, 'sig'>): string =>
  ['spine/v1/receipt', r.v, r.key, r.task, r.model ?? '', r.answered ?? '', r.subject, r.at, r.request, r.result].join('\n');

/** A public key's id: the first 16 hex characters of its digest. */
export const keyId = async (publicKey: string): Promise<string> => (await sha256(`spine/v1/receipt-key\n${publicKey}`)).slice(0, 16);

/** The public keys a receipt may be signed with, from `SPINE_RECEIPT_KEYS` (comma separated, each 32 bytes as base64url), by id. */
export async function receiptKeys(setting: string | undefined): Promise<Map<string, string>> {
  const keys = new Map<string, string>();
  for (const raw of (setting ?? '').split(',')) {
    const key = raw.trim();
    if (/^[A-Za-z0-9_-]{43}$/.test(key)) keys.set(await keyId(key), key);
  }
  return keys;
}

/** What WebCrypto takes as bytes, named as `ingestion/signatures-cms.ts` names it: the build has no DOM types. */
type Source = Parameters<typeof crypto.subtle.digest>[1];

const fromB64url = (text: string): Uint8Array => {
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(text.length / 4) * 4, '=');
  const bin = atob(b64);
  return Uint8Array.from(bin, c => c.charCodeAt(0));
};

/** Whether the signature is good, with Ed25519 in WebCrypto (the browser's and Node's alike). Anything malformed is false, never an error. */
export async function signedBy(publicKey: string, message: string, sig: string): Promise<boolean> {
  try {
    const key = await globalThis.crypto.subtle.importKey('raw', fromB64url(publicKey) as Source, { name: 'Ed25519' }, false, ['verify']);
    return await globalThis.crypto.subtle.verify({ name: 'Ed25519' }, key, fromB64url(sig) as Source, new TextEncoder().encode(message) as Source);
  } catch {
    return false;
  }
}

/**
 * Whether a receipt is good for this request and this result: well formed, signed by a key in `keys`, a translation, for `subject` (when
 * named), and both digests those of what the checker rebuilt itself. The reason it is not, for the tests and the log; never its content.
 */
export async function checkReceipt(
  raw: unknown,
  keys: Map<string, string>,
  expected: { salt: string; request: ReturnType<typeof requestOf>; result: unknown; subject?: string },
): Promise<{ ok: true; receipt: Receipt } | { ok: false; why: 'shape' | 'key' | 'subject' | 'request' | 'result' | 'signature' }> {
  const parsed = receiptSchema.safeParse(raw);
  if (!parsed.success || !SALT.test(expected.salt)) return { ok: false, why: 'shape' };
  const r = parsed.data;
  const publicKey = keys.get(r.key);
  if (!publicKey) return { ok: false, why: 'key' };
  if (expected.subject !== undefined && r.subject !== expected.subject) return { ok: false, why: 'subject' };
  if (r.task !== expected.request.task || r.model !== expected.request.model || (await saltedDigest(expected.salt, expected.request)) !== r.request) return { ok: false, why: 'request' };
  if ((await saltedDigest(expected.salt, expected.result)) !== r.result) return { ok: false, why: 'result' };
  const { sig, ...signed } = r;
  if (!(await signedBy(publicKey, receiptMessage(signed), sig))) return { ok: false, why: 'signature' };
  return { ok: true, receipt: r };
}
