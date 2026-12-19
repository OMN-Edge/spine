import { sodium, toB64 } from '../crypto/sodium';
import { SEALED_CHUNK, STUDY_CHUNK, STUDY_HEAD, chunksOf, sealedSizeOf } from '../crypto/study';

/** What the tests of a study taken in share: the app's side, as the guide says to write it. Invented names; not part of the app. */
export const INBOX = 'inbox-of-sofia-0001';
export const STUDY = 'study-0123456789abcdef';

/** The app's side: the content sealed in independent chunks (`SPS2`) under a key made from the study's key. */
export async function sealStudy(content: Uint8Array, over: { inbox?: string; study?: string; key?: Uint8Array } = {}) {
  const s = await sodium();
  const studyKey = over.key ?? s.randombytes_buf(32);
  const key = s.crypto_kdf_derive_from_key(32, 1, 'SPINEbig', studyKey);
  const prefix = s.randombytes_buf(16);
  const nonce = (last: Uint8Array) => { const n = new Uint8Array(24); n.set(prefix, 0); n.set(last, 16); return n; };
  const chunks = chunksOf(content.length);
  const header = JSON.stringify({ v: 2, inbox: over.inbox ?? INBOX, study: over.study ?? STUDY, name: 'cbct-exemplu.zip', type: 'application/zip', chunk: STUDY_CHUNK, chunks, size: content.length }).padEnd(1024, ' ');
  const sealed = new Uint8Array(sealedSizeOf(content.length));
  sealed.set([0x53, 0x50, 0x53, 0x32], 0);
  sealed.set(prefix, 4);
  sealed.set(s.crypto_secretbox_easy(s.from_string(header), nonce(new Uint8Array(8).fill(0xff)), key), 20);
  for (let i = 0; i < chunks; i++) {
    const idx = new Uint8Array(8); new DataView(idx.buffer).setBigUint64(0, BigInt(i), false);
    sealed.set(s.crypto_secretbox_easy(content.subarray(i * STUDY_CHUNK, (i + 1) * STUDY_CHUNK), nonce(idx), key), STUDY_HEAD + i * SEALED_CHUNK);
  }
  return { sealed, key: toB64(s, studyKey), hash: toB64(s, s.crypto_generichash(32, sealed, null)), chunks };
}

