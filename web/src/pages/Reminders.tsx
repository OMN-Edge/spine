import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, type Reminder } from '../api';
import { useI18n } from '../i18n';
import { useFormat } from '../format';
import { inputClass } from '../components/AuthCard';
import { buttonClass } from '../components/buttons';
import { DateInput } from '../components/DateInput';
import { useListTitles, useTerms } from '../useListTitles';
import { listTitle } from '../titles';
import { cardClass, Loading } from '../components/ui';

const box = `${cardClass} p-4`;

/** A reminder's words in the screen's language (`shown`), and the paper's own a tap away where they differ: a paper from abroad, a check-up at home. */
export function ReminderWords({ text, shown, className }: { text: string; shown: string; className: string }) {
  const { t } = useI18n();
  const [original, setOriginal] = useState(false);
  if (shown === text) return <p className={className}>{text}</p>;
  return (
    <p className={className}>
      {original ? text : shown}{' '}
      <button type="button" onClick={() => setOriginal(!original)} className="text-xs text-brand-700 underline">{original ? t('Show translation') : t('Show original')}</button>
    </p>
  );
}

/**
 * Follow-up reminders (FR-REM, SECURITY.md M-53). A document that says in so many words to come back is proposed here with the date worked out from it;
 * nothing is a reminder until its date and words are confirmed. On the day the person is mailed (and whoever looks after them), with no word of what it is
 * about: the words stay here.
 */
/** What the documents asked for on dates already behind: listed for the record, the first five shown; one can be made a reminder on a day the person picks. */
/** What the papers asked for that has passed, newest first, and the same words for the same day once, with how many papers asked it. */
export function passedRows(rows: Reminder[]): Array<{ row: Reminder; count: number }> {
  const out: Array<{ row: Reminder; count: number }> = [];
  for (const row of [...rows].sort((a, b) => b.due_on.localeCompare(a.due_on))) {
    const same = out.find(o => o.row.due_on === row.due_on && o.row.text.trim().toLowerCase() === row.text.trim().toLowerCase());
    if (same) same.count++;
    else out.push({ row, count: 1 });
  }
  return out;
}

function Passed({ rows: all_, from, day, say, onRemind }: { rows: Reminder[]; from: (r: Reminder) => React.ReactNode; day: (iso: string) => string; say: (text: string) => string; onRemind: (r: Reminder, dueOn: string) => void }) {
  const { t, tn } = useI18n();
  const [all, setAll] = useState(false);
  const grouped = passedRows(all_);
  const rows = grouped.map(g => g.row);
  const countOf = new Map(grouped.map(g => [g.row.id, g.count]));
  const alsoIn = (r: Reminder) => { const others = (countOf.get(r.id) ?? 1) - 1; return others > 0 ? ` · ${tn(others, 'and {n} other document', 'and {n} other documents')}` : ''; };
  const [picking, setPicking] = useState<Record<string, string>>({});
  const shown = all ? rows : rows.slice(0, 5);
  const today = new Date().toISOString().slice(0, 10);
  return (
    <section className="mb-8">
      <h2 className="text-xs font-medium uppercase tracking-wide text-gray-500 mb-1">{t('What your documents asked for')}</h2>
      <p className="text-xs text-gray-500 mb-2">{t('These dates have passed, so no reminder was proposed. Set one if it still matters.')}</p>
      <ul className="space-y-2">
        {shown.map(r => (
          <li key={r.id} className="text-sm border-b border-gray-100 pb-2">
            <ReminderWords text={r.text} shown={say(r.text)} className="text-gray-800" />
            <p className="text-xs text-gray-500 mt-0.5">{from(r)}{r.document_date ? ` · ${day(r.document_date)}` : ''}{alsoIn(r)} · {t('passed {date}', { date: day(r.due_on) })}</p>
            {picking[r.id] !== undefined ? (
              <div className="flex flex-wrap items-center gap-2 mt-1">
                <DateInput aria-label={t('Date of the reminder')} placeholder="YYYY-MM-DD" min={today} value={picking[r.id] ?? ''} onChange={v => setPicking({ ...picking, [r.id]: v })} className="w-40 border border-gray-300 rounded px-2 py-1 text-sm" />
                <button type="button" disabled={!/^\d{4}-\d{2}-\d{2}$/.test(picking[r.id] ?? '')} onClick={() => onRemind(r, picking[r.id]!)} className="text-sm text-brand-700 underline disabled:opacity-50">{t('Set the reminder')}</button>
              </div>
            ) : (
              <button type="button" onClick={() => setPicking({ ...picking, [r.id]: '' })} className="text-xs text-brand-700 underline mt-1">{t('Remind me on a day…')}</button>
            )}
          </li>
        ))}
      </ul>
      {rows.length > 5 && !all && <button type="button" onClick={() => setAll(true)} className="text-xs text-brand-700 underline mt-2">{tn(rows.length - 5, 'Show {n} more', 'Show {n} more')}</button>}
    </section>
  );
}

export default function Reminders() {
  const { t, lang } = useI18n();
  const format = useFormat();
  const say = useTerms().reminder;
  const [rows, setRows] = useState<Reminder[] | null>(null);
  const { titleOf } = useListTitles((rows ?? []).map(r => r.document_id), false);
  const [notice, setNotice] = useState('');
  const [draft, setDraft] = useState<Record<string, { text: string; due_on: string }>>({});

  const load = useCallback(async () => {
    try { setRows((await api.reminders.list()).reminders); } catch { setRows([]); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const act = async (fn: () => Promise<unknown>) => {
    setNotice('');
    try { await fn(); } catch (err) { setNotice(err instanceof Error ? err.message : t('Something went wrong. Try again.')); }
    await load();
  };
  if (!rows) return <Loading />;

  const of = (status: Reminder['status']) => rows.filter(r => r.status === status);
  // What is confirmed is what the person read: the words in the screen's language, which they can still change.
  const editing = (r: Reminder) => draft[r.id] ?? { text: say(r.text), due_on: r.due_on };
  const from = (r: Reminder) => <Link to={`/documents/${r.document_id}`} className="text-brand-700 hover:underline">{listTitle(titleOf({ id: r.document_id, title: r.document_title }) || t('Document'), lang)}</Link>;
  const day = (iso: string) => format.date(iso);

  return (
    <div className="max-w-2xl">
      <h1 className="font-display text-[1.75rem] leading-tight font-normal text-gray-900 mb-1">{t('Reminders')}</h1>
      <p className="text-sm text-gray-500 mb-6">{t('Follow-ups that your documents ask for. Nothing is set until you confirm its date and words. You are mailed on the day, with no word of what it is about.')}</p>
      {notice && <p role="alert" className="text-sm text-red-700 mb-3">{notice}</p>}

      {rows.every(r => r.status === 'dismissed' || r.status === 'passed') && <p className="text-sm text-gray-500 mb-8">{t('No reminders yet. When a document says to come back, it appears here for you to confirm.')}</p>}

      {of('proposed').length > 0 && (
        <section className="mb-8">
          <h2 className="text-xs font-medium uppercase tracking-wide text-gray-500 mb-2">{t('To confirm')}</h2>
          <ul className="space-y-3">
            {of('proposed').map(r => (
              <li key={r.id} className={box}>
                <p className="text-xs text-gray-500 mb-2">{from(r)}{r.document_date ? ` · ${day(r.document_date)}` : ''}</p>
                <input aria-label={t('Words of the reminder')} value={editing(r).text} maxLength={300} onChange={e => setDraft({ ...draft, [r.id]: { ...editing(r), text: e.target.value } })} className={inputClass} />
                {say(r.text) !== r.text && <p className="text-xs text-gray-500 mt-1 break-words">{t('Original')}: {r.text}</p>}
                <div className="flex flex-wrap items-center gap-3 mt-2">
                  <DateInput aria-label={t('Date of the reminder')} placeholder="YYYY-MM-DD" value={editing(r).due_on} onChange={v => setDraft({ ...draft, [r.id]: { ...editing(r), due_on: v } })} className="w-44 border border-gray-300 rounded-lg px-3 py-2 text-sm" />
                  <button onClick={() => void act(() => api.reminders.update(r.id, { status: 'confirmed', text: editing(r).text, due_on: editing(r).due_on }))} className={buttonClass}>{t('Set the reminder')}</button>
                  <button onClick={() => void act(() => api.reminders.update(r.id, { status: 'dismissed' }))} className="text-sm text-gray-600 underline">{t('Not needed')}</button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {of('confirmed').length > 0 && (
        <section className="mb-8">
          <h2 className="text-xs font-medium uppercase tracking-wide text-gray-500 mb-2">{t('Coming up')}</h2>
          <ul className="space-y-3">
            {of('confirmed').map(r => (
              <li key={r.id} className={box}>
                <ReminderWords text={r.text} shown={say(r.text)} className="text-sm text-gray-900" />
                <p className="text-xs text-gray-500 mt-1">{t('Due {date}', { date: day(r.due_on) })} · {from(r)}</p>
                <div className="flex gap-3 mt-3 text-sm">
                  <button onClick={() => void act(() => api.reminders.update(r.id, { status: 'done' }))} className="text-brand-700 underline">{t('Mark done')}</button>
                  <button onClick={() => void act(() => api.reminders.remove(r.id))} className="text-gray-600 underline">{t('Delete')}</button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {of('passed').length > 0 && <Passed rows={of('passed')} from={from} day={day} say={say} onRemind={(r, dueOn) => void act(() => api.reminders.update(r.id, { status: 'confirmed', due_on: dueOn }))} />}

      {of('done').length > 0 && (
        <section>
          <h2 className="text-xs font-medium uppercase tracking-wide text-gray-500 mb-2">{t('Done')}</h2>
          <ul className="space-y-2">
            {of('done').map(r => (
              <li key={r.id} className="text-sm text-gray-500 flex items-center justify-between gap-3">
                <span className="truncate">{say(r.text)} · {from(r)}</span>
                <button onClick={() => void act(() => api.reminders.remove(r.id))} className="text-xs underline shrink-0">{t('Delete')}</button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
