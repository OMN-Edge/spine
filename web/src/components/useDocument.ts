import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type Document } from '../api';
import { useOnDataChanged } from '../dataChanged';
import { awaitsReading, couldNotBeRead } from '../processing';

/**
 * The owner's document, as their page shows it: loaded when the page opens on it, and only it (an answer for one left since, a link followed to another before it
 * came, is not shown over it); read again every few seconds while it is being read, and when the chat changes it, unless the person is editing it (`editing`).
 * `onOpen` is told when the page opens on another document, before it comes, and `onFirst` when it has come: the first load decides how the page starts.
 */
export function useDocument(id: string | undefined, { editing, onOpen, onFirst }: { editing: boolean; onOpen: () => void; onFirst: (doc: Document) => void }) {
  const [doc, setDoc] = useState<Document | null>(null);
  const [loading, setLoading] = useState(true);

  // The document the page is on now.
  const showing = useRef(id);
  showing.current = id;
  const load = useCallback(async () => {
    if (!id) return;
    const loaded = await api.documents.get(id);
    if (showing.current !== id) return;
    setDoc(loaded);
    return loaded;
  }, [id]);

  useEffect(() => {
    // A different document: nothing of the last one carries over, and the page says it is loading until this one comes, as on a first visit (it went on showing
    // the last one, and told the assistant it was on screen).
    setDoc(null); setLoading(true);
    onOpen();
    load()
      .then(loaded => { if (loaded) onFirst(loaded); })
      .finally(() => { if (showing.current === id) setLoading(false); });
    // Only the first load of a document decides how the page starts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // Opened while it is still being read (from an upload's list or the chat's report): its details come when the reading ends, so it is
  // read again every few seconds until then, rather than showing empty sections.
  const beingRead = !!doc?.reading || (!!doc && awaitsReading(doc) && doc.grouping_confirmed !== false);
  // Asked about and not read: nothing reads it until the owner asks, so the page says so and offers that, and does not wait.
  const unread = !!doc && !beingRead && couldNotBeRead(doc) && doc.grouping_confirmed !== false;
  const readAgain = useCallback(async () => {
    if (!doc) return;
    try { await api.sourceFiles.readAgain(doc.source_file_id); } catch { /* being read already: the page shows it */ }
    await load();
  }, [doc?.source_file_id, load]);
  useEffect(() => {
    if (!beingRead || editing) return;
    // Waiting for the reading service takes minutes or hours: asked less often then.
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') void load(); }, doc?.waiting ? 30_000 : 3000);
    return () => window.clearInterval(timer);
  }, [beingRead, editing, load, !!doc?.waiting]);

  // A change made from the chat (a note, a correction): read the document again, unless the person is editing it.
  useOnDataChanged(() => { if (!editing) void load(); });

  return { doc, loading, load, beingRead, unread, readAgain };
}
