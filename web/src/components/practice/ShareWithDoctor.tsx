import { useEffect, useState } from 'react';
import { api, type Document } from '../../api';
import { vaultState } from '../../crypto/vault-state';
import { sealLinkKeyFor, sealPracticeMessage } from '../../crypto/practice';
import { handOver, keyForConnection, LinkLeftLive } from '../../practice';
import { msg, useI18n } from '../../i18n';
import { useFormat } from '../../format';
import { action } from '../buttons';
import AssistantTick from './AssistantTick';

/**
 * The patient shares documents with a doctor they are connected with (SECURITY.md M-60): a share link like any other, of the documents chosen or
 * of everything, for as long as chosen (an hour to thirty days, as every link), whose key is sealed on this device to the doctor's pinned key
 * and kept at the server for that doctor alone. The address with its key is never shown or sent. When the doctor asked for something, the
 * documents whose words match what they wrote are offered first, found on this device by words only: no model reads the ask.
 */
const DURATIONS = [
  { hours: 2, label: msg('For 2 hours') },
  { hours: 24, label: msg('For a day') },
  { hours: 24 * 7, label: msg('For a week') },
  { hours: 24 * 30, label: msg('For 30 days') },
] as const;

/** Words of an ask worth looking for: four letters or more, the longest first, at most five. */
export function askWords(text: string): string[] {
  return [...new Set(text.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? [])].sort((a, b) => b.length - a.length).slice(0, 5);
}

export default function ShareWithDoctor({ connection, doctorName, ask, onDone, onCancel }: {
  connection: { id: string; pin: string | null; doctorKey: string | null };
  doctorName: string;
  ask: { seq: number; text: string } | null;
  onDone: () => void;
  onCancel: () => void;
}) {
  const { t, tn } = useI18n();
  const format = useFormat();
  const [suggested, setSuggested] = useState<Document[] | null>(null);
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<Document[]>([]);
  const [picked, setPicked] = useState<Map<string, Document>>(new Map());
  const [everything, setEverything] = useState(false);
  const [hours, setHours] = useState<number>(ask ? 24 * 7 : 2);
  const [questions, setQuestions] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!ask) { setSuggested([]); return; }
    let live = true;
    void (async () => {
      const hits = new Map<string, { doc: Document; n: number }>();
      for (const word of askWords(ask.text)) {
        for (const d of await api.documents.list({ q: word, limit: '20' }).catch(() => [] as Document[])) {
          const h = hits.get(d.id);
          hits.set(d.id, { doc: d, n: (h?.n ?? 0) + 1 });
        }
      }
      if (live) setSuggested([...hits.values()].sort((a, b) => b.n - a.n).slice(0, 6).map(h => h.doc));
    })();
    return () => { live = false; };
  }, [ask]);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) { setFound([]); return; }
    const timer = window.setTimeout(() => { void api.documents.list({ q, limit: '20' }).then(setFound).catch(() => setFound([])); }, 250);
    return () => window.clearTimeout(timer);
  }, [query]);

  const toggle = (d: Document) => setPicked(p => { const n = new Map(p); if (n.has(d.id)) n.delete(d.id); else n.set(d.id, d); return n; });

  const share = async () => {
    const unlocked = vaultState.session()?.unlocked;
    if (!unlocked) return;
    setBusy(true);
    setError('');
    try {
      const trusted = await keyForConnection(connection.id, connection.pin, connection.doctorKey);
      if (!trusted || trusted.key === null) { setError(t('The key Spine gives for {name} is not the one this account kept. Nothing was shared.', { name: doctorName })); return; }
      const ids = [...picked.keys()];
      const made = await api.share.create({
        label: t('For {name}', { name: doctorName }),
        scope: everything ? 'all' : 'document_ids',
        ...(everything ? {} : { scope_value: ids }),
        expires_hours: hours,
        include_scans: true,
        require_approval: false,
        allow_chat: questions,
      });
      // The link is live once made: if the doctor is not given it, or not told, it is ended again.
      await handOver(made.id, async () => {
        const key = new URL(made.url).hash.slice(1);
        if (!key) throw new Error('the new link carries no key');
        await api.connections.grant(made.id, connection.id, await sealLinkKeyFor(unlocked, trusted.key, key), made.expires_at);
        const what = everything ? t('I shared everything with you.') : tn(ids.length, 'I shared a document with you.', 'I shared {n} documents with you.');
        await api.connections.write(connection.id, await sealPracticeMessage(unlocked, trusted.key, { by: 'patient', kind: 'shared', text: what, ask: ask?.seq ?? null, documents: everything ? 0 : ids.length, until: made.expires_at }));
      });
      onDone();
    } catch (err) {
      setError(err instanceof LinkLeftLive ? t('It was not shared, but the link made for it is still open. End it from Share.') : t('Nothing was shared. Check your connection and try again.'));
    } finally {
      setBusy(false);
    }
  };

  const row = (d: Document) => (
    <li key={d.id}>
      <label className="flex items-start gap-3 px-3 py-2.5 hover:bg-gray-50">
        <input type="checkbox" className="mt-1" checked={picked.has(d.id)} onChange={() => toggle(d)} disabled={everything} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm text-gray-900">{d.title || t('Untitled document')}</span>
          {d.doc_date && <span className="block text-xs text-gray-500">{format.dateOrAsIs(d.doc_date)}</span>}
        </span>
      </label>
    </li>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 py-3">
      <h2 className="text-base font-semibold text-gray-900">{t('Share with {name}', { name: doctorName })}</h2>
      {ask && (
        <p className="mt-2 rounded-lg border border-dashed border-brand-200 px-3 py-2 text-sm text-gray-800">
          <span className="block text-xs text-gray-500">{t('{name} asked', { name: doctorName })}</span>{ask.text}
        </p>
      )}
      {ask && suggested && suggested.length > 0 && (
        <>
          <p className="mt-4 text-sm font-medium text-gray-900">{t('These might be what is meant')}</p>
          <p className="text-xs text-gray-500">{t('Found on this device by the words of the request. Tick the right ones.')}</p>
          <ul className="mt-2 divide-y divide-gray-100 rounded-lg border border-gray-200 bg-white">{suggested.map(row)}</ul>
        </>
      )}
      <label className="mt-4 block text-sm font-medium text-gray-900" htmlFor="share-find">{t('Find a document')}</label>
      <input id="share-find" value={query} onChange={e => setQuery(e.target.value)} placeholder={t('A word from its title or contents')} className="mt-1 w-full rounded border border-gray-300 px-3 py-2 text-base" disabled={everything} />
      {found.length > 0 && <ul className="mt-2 divide-y divide-gray-100 rounded-lg border border-gray-200 bg-white">{found.filter(d => !suggested?.some(s => s.id === d.id)).map(row)}</ul>}
      <label className="mt-4 flex items-center gap-2 text-sm text-gray-800">
        <input type="checkbox" checked={everything} onChange={e => setEverything(e.target.checked)} />
        {t('Everything in these records instead')}
      </label>
      <fieldset className="mt-4">
        <legend className="text-sm font-medium text-gray-900">{t('How long')}</legend>
        <div className="mt-2 flex flex-wrap gap-2">
          {DURATIONS.map(d => (
            <label key={d.hours} className={`cursor-pointer rounded-full border px-3 py-1 text-sm ${hours === d.hours ? 'border-brand-600 bg-brand-50 text-brand-800' : 'border-gray-300 text-gray-700'}`}>
              <input type="radio" name="share-hours" className="sr-only" checked={hours === d.hours} onChange={() => setHours(d.hours)} />{t(d.label)}
            </label>
          ))}
        </div>
      </fieldset>
      <AssistantTick name={doctorName} checked={questions} onChange={setQuestions} />
      <p className="mt-4 text-xs leading-relaxed text-gray-500">{t('It ends on its own, and you can end it sooner from Share. What {name} has already read may have been copied.', { name: doctorName })}</p>
      {error && <p role="alert" className="mt-2 text-sm text-red-600">{error}</p>}
      <div className="mt-4 flex gap-2 pb-2">
        <button type="button" onClick={() => void share()} disabled={busy || (!everything && picked.size === 0)} className={action()}>
          {everything ? t('Share everything') : picked.size > 0 ? t('Share {n} with {name}', { n: picked.size, name: doctorName }) : t('Choose documents first')}
        </button>
        <button type="button" onClick={onCancel} className={action({ kind: 'outlined' })}>{t('Not now')}</button>
      </div>
    </div>
  );
}
