import { v4 as uuidv4 } from 'uuid';
import { getStore } from '../store/index.js';
import { describeError } from '../failure.js';
import { logger } from '../logger.js';
import { scheduleLinkingAcross } from '../linking/index.js';
import type { Manifest } from './manifest.js';
import type { LeftEpisode, LinkEnd } from './restore-again.js';

/** A link of a file that failed, its ends as the description keeps them; an end in another file that failed is named by that file's place (`file`), which the import turns into its upload. */
export type FailedLink = Omit<Manifest['links'][number], 'from' | 'to'> & { from: LinkEnd | { file: number; document: number }; to: LinkEnd | { file: number; document: number } };

/**
 * The links and episodes of an export, written once the files they join have been restored. A link names its documents by place in the
 * manifest, and a document only has an id once its file is restored, which happens in the background and one file at a time; so each restore
 * says what ids it made, and when the last has answered they are written, in the state they were exported in (an owner's decision stays the
 * owner's, a dismissal stays a dismissal). No model is called for them.
 *
 * Into an archive that already holds some of the documents, a document already held stands for the exported one (`hold`), so what the export
 * says of it is not lost: a link from it to a new document is kept, and so is its place in an episode. What the archive already holds wins
 * wherever the two meet, and nothing of it is changed:
 *  - a link whose two ends were both already held is left out (the archive has its own links for them), and one the archive already has is not
 *    written twice;
 *  - an episode keeps the documents that are new or in no episode of the archive's: a document is in one episode at a time, and making one would
 *    take it out of the owner's;
 *  - an episode that met one of the archive's (a document of it was already in one) comes back as a suggestion, with its title, for the owner to
 *    look at, never merged into theirs; one the export had turned down is left out then.
 * Then, where the archive held records before, the new documents are looked at for links to those it held (`scheduleLinkingAcross`): pairs no
 * model has judged, which costs a model call each new document with a candidate, as uploading it would.
 *
 * A file whose restore failed has no documents to name: the links and episodes that name one of its documents are handed back (`leftOver`), with
 * their other ends as the documents they became, and kept with the file, so restoring it again later writes them (`restore-again.ts`).
 */
export class LinkRestore {
  private waiting = 0;
  private done = false;
  /** The files that said they finished: a second word from one (a failure after it had answered) is not counted twice. */
  private readonly answered = new Set<number>();
  private readonly ids = new Map<string, string>();
  /** Documents of the export already held here, by place: their ids are the archive's. */
  private readonly held = new Set<string>();
  /** The files whose restore failed. */
  private readonly failed = new Set<number>();

  constructor(
    private readonly userId: string,
    private readonly links: Manifest['links'],
    private readonly episodes: Manifest['episodes'] = [],
    /** Whether the archive held records before this import: only then are the new documents looked at for links to the old. */
    private readonly intoRecords = false,
    /** What of the links and episodes names a document of a file that failed, once they are written. */
    private readonly leftOver: (fileIndex: number, links: FailedLink[], episodes: LeftEpisode[]) => void = () => {},
  ) {}

  /** A file is being restored, and will say when it is done. */
  expect(): void { this.waiting += 1; }

  /** A document of the export is one the archive already holds: links and episodes that name it name the archive's own. */
  hold(fileIndex: number, document: number, documentId: string): void {
    this.ids.set(`${fileIndex}:${document}`, documentId);
    this.held.add(`${fileIndex}:${document}`);
  }

  /** A file's restore ended: the new ids of its documents in the manifest's order (null for one set aside), or null if it failed. */
  finished(fileIndex: number, documentIds: Array<string | null> | null): void {
    if (this.answered.has(fileIndex)) return;
    this.answered.add(fileIndex);
    if (documentIds === null) this.failed.add(fileIndex);
    documentIds?.forEach((id, document) => { if (id && !this.held.has(`${fileIndex}:${document}`)) this.ids.set(`${fileIndex}:${document}`, id); });
    this.waiting -= 1;
    this.run();
  }

  /** Every file has been started; the links are written when the last one is done. */
  sealed(): void { this.done = true; this.run(); }

  private run(): void {
    if (!this.done || this.waiting > 0) return;
    this.done = false; // once
    const links = this.links.splice(0);
    const episodes = this.episodes.splice(0);
    void this.write(links, episodes).catch(err => logger.warn('the links of an export could not be restored', { error: describeError(err) }));
  }

  private async write(links: Manifest['links'], episodes: Manifest['episodes']): Promise<void> {
    const store = getStore();
    const now = new Date().toISOString();
    const idOf = (end: { file: number; document: number }) => this.ids.get(`${end.file}:${end.document}`);
    const isHeld = (end: { file: number; document: number }) => this.held.has(`${end.file}:${end.document}`);

    const existing = new Set((await store.links.all(this.userId)).map(l => `${l.from_document_id}|${l.to_document_id}|${l.kind}`));
    for (const l of links) {
      const from = idOf(l.from); const to = idOf(l.to);
      if (!from || !to || (isHeld(l.from) && isHeld(l.to)) || existing.has(`${from}|${to}|${l.kind}`)) continue;
      try {
        await store.links.add(this.userId, { from_document_id: from, to_document_id: to, kind: l.kind, source: l.source, state: l.state, reason: l.reason, confidence: l.confidence }, now, true);
      } catch (err) {
        logger.warn('a link from an export could not be restored', { error: describeError(err) });
      }
    }

    // The archive's own episodes, and which documents are in one, shown or not (one being read again is in its episode too): those are never moved.
    const theirs = await store.episodes.list(this.userId);
    const inOne = new Set((await store.episodes.heldDocuments(this.userId)).map(m => m.document_id));
    const sameAs = new Set(theirs.map(e => [...e.document_ids].sort().join('|')));
    const made = new Map<number, string>();
    for (const [index, e] of episodes.entries()) {
      const named = e.documents.flatMap(d => (idOf(d) ? [idOf(d)!] : []));
      const free = named.filter(id => !inOne.has(id));
      const met = free.length < named.length;
      if (free.length === 0 || sameAs.has([...free].sort().join('|'))) continue;
      // An episode that met one of the archive's: a suggestion with its title, kept by the owner's side so the app's own suggestions do not replace it.
      const restored = met
        ? (e.state === 'dismissed' ? null : { title: e.title, state: 'proposed' as const, source: 'owner' as const })
        : { title: e.title, state: e.state, source: e.source };
      if (!restored) continue;
      try {
        const id = uuidv4();
        await store.episodes.create(this.userId, { id, ...restored, documentIds: free }, now);
        made.set(index, id);
        for (const id of free) inOne.add(id);
      } catch (err) {
        logger.warn('an episode from an export could not be restored', { error: describeError(err) });
      }
    }

    for (const f of this.failed) {
      // A document of the failed file the archive already held is named by the archive's own (it is not made again when the file is restored).
      // One in another file that failed is named by that file, and whichever of the two is restored first fills its side in for the other (`restore-again.ts`).
      const endOf = (e: { file: number; document: number }) => (isHeld(e) || !this.failed.has(e.file) ? (idOf(e) ? { id: idOf(e)! } : null)
        : e.file === f ? { document: e.document } : { file: e.file, document: e.document });
      const left = links.flatMap(l => {
        if (l.from.file !== f && l.to.file !== f) return [];
        const from = endOf(l.from); const to = endOf(l.to);
        return from && to ? [{ ...l, from, to }] : [];
      });
      const theirs = episodes.flatMap((e, index) => {
        const documents = e.documents.filter(d => d.file === f).map(d => d.document);
        // An episode the import made none of (every document of it in files that failed) gets its id now, the same for each of those files, so they join one episode.
        if (documents.length > 0 && !made.has(index)) made.set(index, uuidv4());
        return documents.length > 0 ? [{ id: made.get(index)!, title: e.title, state: e.state, source: e.source, documents }] : [];
      });
      this.leftOver(f, left, theirs);
    }

    if (this.intoRecords) {
      const added = [...this.ids.entries()].filter(([place]) => !this.held.has(place)).map(([, id]) => id);
      void scheduleLinkingAcross(this.userId, added);
    }
  }
}
