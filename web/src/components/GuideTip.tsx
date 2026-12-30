import { useEffect, useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, type GuideKey, type GuideState } from '../api';
import { useAuth } from '../auth';
import { useGuide } from '../guide';
import { useI18n } from '../i18n';
import { fieldClass } from './AuthCard';
import { outlinedButtonClass } from './buttons';
import { useChat } from './ChatProvider';
import { helpTopic, HELP_VALUES } from 'spine-core/help';
import { changeProfile, useProfiles } from '../profiles';
import { OWN_DEFAULT_NAME } from '../own-name';

/**
 * A tip shown the first time something happens (an upload waits for its grouping, documents have been read, a link has been made, results,
 * doctors or a suggested connection are read), until the person puts it away. One key can be shown in more than one place (results on a
 * document and on Trends), and "Got it" in either puts both away. "Tell me more" opens the fixed answer about it in the chat. Nothing in
 * the demo, which keeps nothing.
 */
export default function GuideTip({ tip, topic, className = 'mb-4', children }: { tip: GuideKey; topic?: string; className?: string; children: React.ReactNode }) {
  const { t } = useI18n();
  const guide = useGuide();
  const chat = useChat();
  const showing = !!guide?.state && !guide.isDone(tip);
  const [more, setMore] = useState(false);
  const inPlace = typeof window !== 'undefined' && !!window.matchMedia?.('(max-width: 639px)').matches;
  const found = topic ? helpTopic(topic) : null;
  useEffect(() => { if (showing) guide?.shown(tip); }, [showing, tip]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!showing) return null;
  return (
    <div role="note" className={`${className} flex gap-3 rounded-lg border border-brand-200 bg-brand-50 px-4 py-3 text-sm text-brand-900`}>
      <svg viewBox="0 0 24 24" className="mt-0.5 h-4 w-4 shrink-0 text-brand-600" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.4 1 1.1 1 1.9V16h5v-.2c0-.8.4-1.5 1-1.9A6 6 0 0 0 12 3z" />
      </svg>
      <div className="min-w-0 flex-1">
        <div>{children}</div>
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs font-medium">
          <button type="button" onClick={() => guide?.done(tip)} className="text-brand-700 hover:underline">{t('Got it')}</button>
          {topic && chat?.enabled && (
            <button type="button" aria-expanded={inPlace ? more : undefined} onClick={() => {
              // On a phone the assistant would cover the screen the tip is about: the help opens here, under the tip.
              if (inPlace) { setMore(m => !m); return; }
              chat.startNew(); chat.setOpen(true); void chat.help(topic, { fresh: true });
            }} className="text-brand-700 hover:underline">{t('Tell me more')}</button>
          )}
        </div>
        {more && found && <div className="mt-2 space-y-1.5 text-xs text-gray-700">{found.paragraphs.map(p => <p key={p}>{t(p, HELP_VALUES)}</p>)}</div>}
      </div>
    </div>
  );
}

/** The first upload waiting for its grouping, on the upload page: the page scrolls to it once the uploads are listed (`Upload.tsx`). */
export const GROUPING_WAITS = '/upload#grouping';

/** Where "Review" leads: an upload waiting for its grouping has nothing in the review queue yet, so to the first such upload on the upload page. */
export const reviewTarget = (progress: { grouping_waiting: number }): string => (progress.grouping_waiting > 0 ? GROUPING_WAITS : '/review');

/** A step is ticked only once the ones before it are, so a share made from sample records never shows as done above an "Add your first document" that is not. */
export const stepsDone = (progress: { uploads: number; reviewed: number; shares: number }): boolean[] => {
  let before = true;
  return [progress.uploads > 0, progress.reviewed > 0, progress.shares > 0].map(raw => (before = before && raw));
};

/** The first step is the name: an account's first records are called "Me", which is no name, and the card and a share link start from the profile's. Ticked once it has one. */
export const needsName = (person: { name: string; shared?: unknown } | undefined): boolean => !!person && !person.shared && person.name === OWN_DEFAULT_NAME;

const cardClass = 'mb-6 rounded-lg border border-gray-200 bg-white px-4 py-3';
const hideClass = 'text-xs text-gray-500 hover:text-gray-800 hover:underline';

/** The first step, asked where the person is: the name alone. The rest of the profile stays on its page, for when a card or a link needs it. */
function NameStep({ save }: { save: (name: string) => Promise<void> }) {
  const { t } = useI18n();
  const id = useId();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const typed = name.trim().slice(0, 60);
    if (!typed) return;
    setBusy(true); setFailed(false);
    try { await save(typed); } catch { setFailed(true); setBusy(false); }
  };
  return (
    <form onSubmit={submit} className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2.5 gap-y-1.5">
      <label htmlFor={id} className="text-gray-800">{t('Whose documents are these?')}</label>
      <input id={id} type="text" autoComplete="name" maxLength={60} placeholder={t('Your name')} value={name} onChange={e => setName(e.target.value)} className={`${fieldClass} min-w-0 flex-1 basis-40 !px-3 !py-1.5 text-sm`} />
      <button type="submit" disabled={busy || !name.trim()} className={outlinedButtonClass}>{t('Save')}</button>
      {failed && <p role="alert" className="w-full text-sm text-red-600">{t('The name could not be saved. Try again.')}</p>}
    </form>
  );
}

/**
 * The first steps as they are drawn, apart from where their state comes from. `own` is the account's own person where the open records
 * are theirs: only then is the name asked, and it is asked here, not on another page.
 */
export function FirstSteps({ own, progress, onHide, saveName }: { own: { name: string } | null; progress: GuideState['progress']; onHide: () => void; saveName: (name: string) => Promise<void> }) {
  const { t } = useI18n();
  const ticked = stepsDone(progress);
  const steps: Array<{ done: boolean; label: string; to?: string; action?: string }> = [
    ...(own ? [{ done: !needsName(own), label: t('Whose documents are these?') }] : []),
    { done: ticked[0], label: t('Add your first document'), to: '/upload', action: t('Add') },
    { done: ticked[1], label: t('Review what was read from it'), to: reviewTarget(progress), action: t('Review') },
    { done: ticked[2], label: t('Share it with a doctor, when you need to'), to: '/share', action: t('Share') },
  ];
  const next = steps.findIndex(s => !s.done);
  return (
    <section aria-label={t('Get started')} className={cardClass}>
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-sm font-medium text-gray-900">{t('Get started')}</h2>
        <button type="button" onClick={onHide} className={hideClass}>{t('Hide')}</button>
      </div>
      <ol className="mt-2 space-y-1.5">
        {steps.map((step, i) => (
          // Once the first document is in, the strip is its next step only (as on a phone): the timeline's cards come first.
          <li key={step.label} className={`${i === next ? 'flex' : ticked[0] ? 'hidden' : 'hidden sm:flex'} flex-wrap items-center gap-x-2.5 gap-y-1.5 text-sm`}>
            <span aria-hidden="true" className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold ${step.done ? 'bg-emerald-500 text-white' : i === next ? 'border-2 border-brand-500 text-brand-600' : 'border border-gray-300 text-gray-500'}`}>
              {step.done ? '✓' : i + 1}
            </span>
            {!step.done && i === next && !step.to ? <NameStep save={saveName} /> : <>
              <span className={`min-w-0 flex-1 ${step.done ? 'text-gray-500 line-through' : 'text-gray-800'}`}>
                {step.label}<span className="sr-only">{step.done ? ` (${t('done')})` : ''}</span>
              </span>
              {!step.done && i === next && step.to && <Link to={step.to} className="shrink-0 text-xs font-medium text-brand-600 hover:underline">{step.action}</Link>}
            </>}
          </li>
        ))}
      </ol>
    </section>
  );
}

/**
 * The first steps, on the timeline, ticked off from the person's own records (sample records do not count) until all are done or the
 * list is put away.
 */
export function GetStarted() {
  const guide = useGuide();
  const { people } = useProfiles(true);
  const open = people?.profiles.find(p => p.id === people.current);
  const progress = guide?.state?.progress;
  // The name is asked for the account's own records: the card and a share link start from it, so it is written once, here or on the profile's page.
  const own = open && !open.shared ? open : null;
  const all = !!progress && stepsDone(progress).every(Boolean) && !needsName(own ?? undefined);
  const showing = !!progress && !guide?.isDone('checklist') && !all;
  useEffect(() => { if (all && !guide?.isDone('checklist')) guide?.done('checklist'); }, [all]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (showing) guide?.shown('checklist'); }, [showing]); // eslint-disable-line react-hooks/exhaustive-deps
  // Someone let in to read only has none of these steps to take in these records.
  if (!showing || !progress || open?.shared?.role === 'viewer') return null;
  return <FirstSteps own={own} progress={progress} onHide={() => guide?.done('checklist')} saveName={name => (own ? changeProfile(own.id, { name }) : Promise.resolve())} />;
}

/**
 * Which of the demo's records the card's first two lines open: the newest laboratory result, and a value measured three times or more
 * (the one measured most). Null where the records have none, and the line is left out, not promised.
 */
export function demoTargets(documents: Array<{ id: string; doc_type: string | null; doc_date: string | null }>, names: Array<{ canonical: string; numeric_count: number; hidden?: boolean }>): { document: string | null; value: string | null } {
  const lab = documents.filter(d => d.doc_type === 'lab_result').sort((a, b) => (b.doc_date ?? '').localeCompare(a.doc_date ?? ''))[0];
  const value = names.filter(n => n.numeric_count >= 3 && !n.hidden).sort((a, b) => b.numeric_count - a.numeric_count)[0];
  return { document: lab?.id ?? null, value: value?.canonical ?? null };
}

const rowClass = '-mx-2 flex items-center justify-between gap-3 rounded px-2 py-1.5 text-sm text-gray-800 hover:bg-gray-50';
const actionClass = 'shrink-0 text-xs font-medium text-brand-600';

/**
 * What to try in the demo, in the place and the shape of an account's first steps, with no numbers: these are not steps. Each line is a
 * whole row to tap. The demo answers no question and makes no link (its pass is for reading an upload), so the card offers neither; it
 * says where sharing is explained.
 */
export function TryItCard({ document, value, uploads, onHide }: { document: string | null; value: string | null; uploads: { uploads: number; pages: number } | null; onHide: () => void }) {
  const { t } = useI18n();
  return (
    <section aria-label={t('Try it')} className={cardClass}>
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-sm font-medium text-gray-900">{t('Try it')}</h2>
        <button type="button" onClick={onHide} className={hideClass}>{t('Hide')}</button>
      </div>
      <ul className="mt-1">
        {document && <li><Link to={`/documents/${document}`} className={rowClass}>{t('Open a blood test and see what was read from it')}<span aria-hidden="true" className={actionClass}>{t('Open')}</span></Link></li>}
        {value && <li><Link to={`/trends?name=${encodeURIComponent(value)}`} className={rowClass}>{t('Follow one value from one blood test to the next')}<span aria-hidden="true" className={actionClass}>{t('Open')}</span></Link></li>}
        {uploads && <li><Link to="/upload" className={rowClass}>{t('Add a document of your own: up to {uploads} files, {pages} pages of each', uploads)}<span aria-hidden="true" className={actionClass}>{t('Add')}</span></Link></li>}
      </ul>
      <p className="mt-1.5 text-sm text-gray-500">
        {t('Sharing needs an account, so it is not in the demo.')} <a href="/how-it-works#sharing" target="_blank" rel="noopener" className="text-brand-600 hover:underline">{t('How sharing works')}</a>
      </p>
    </section>
  );
}

// Put away for the tab: the demo itself ends with the page, so nothing is kept.
let tryItHidden = false;

export function TryIt() {
  const { demoUploads } = useAuth();
  const [hidden, setHidden] = useState(tryItHidden);
  const [targets, setTargets] = useState<{ document: string | null; value: string | null }>({ document: null, value: null });
  useEffect(() => {
    if (hidden) return;
    let live = true;
    Promise.all([api.documents.listAll(), api.trends.names()]).then(([documents, names]) => { if (live) setTargets(demoTargets(documents, names)); }).catch(() => undefined);
    return () => { live = false; };
  }, [hidden]);
  if (hidden) return null;
  return <TryItCard {...targets} uploads={demoUploads} onHide={() => { tryItHidden = true; setHidden(true); }} />;
}
