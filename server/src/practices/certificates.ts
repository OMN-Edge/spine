import { createHash, randomUUID } from 'node:crypto';
import { getAccountsStore } from 'spine-core/store/index.js';
import { objects } from '../objects/index.js';

/**
 * A doctor's college certificate (docs/doctors.md, "The register step"): the photo or PDF a doctor gives, kept in the object store with the account,
 * not end-to-end encrypted, so a person with the support job can open it. Its fingerprint is what flags the same file on another account, and is
 * kept when the account is deleted; the file itself goes then, unless the practice was declined as a fraud (SECURITY.md M-60).
 */
export const CERTIFICATE_BYTES = 8 * 1024 * 1024;

/** What the bytes are, from their first bytes and never from a name the browser gave: a PDF or a photo, or null for anything else. */
export function certificateType(bytes: Buffer): 'application/pdf' | 'image/jpeg' | 'image/png' | 'image/webp' | null {
  if (bytes.length < 12) return null;
  if (bytes.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

export const fingerprintOf = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

/** Keeps a new certificate for the account, and removes the one it replaces unless a fraud row holds it. */
export async function keepCertificate(userId: string, bytes: Buffer, contentType: string, now: string) {
  const key = `certificates/${randomUUID()}`;
  await objects().put(key, bytes);
  const fingerprint = fingerprintOf(bytes);
  const replaced = await getAccountsStore().practices.setCertificate(userId, { object_key: key, content_type: contentType, size: bytes.length, fingerprint, uploaded_at: now });
  if (replaced) await removeUnlessHeld(replaced);
  return { fingerprint };
}

/** Removes a certificate's file when no fraud row keeps it. */
export async function removeUnlessHeld(objectKey: string): Promise<void> {
  if (!(await getAccountsStore().practices.certificateHeld(objectKey))) await objects().remove(objectKey);
}

/** What an account's deletion does to its certificate: the file goes, unless it was kept as a fraud's. */
export async function removeCertificateOf(userId: string): Promise<void> {
  const c = await getAccountsStore().practices.certificate(userId);
  if (c) await removeUnlessHeld(c.object_key);
}
