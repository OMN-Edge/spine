import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { DateInput } from '../components/DateInput';
import { planNeed, planRefusal, requestUpgrade } from '../billing';
import { api, ApiError, type Document, type Episode, type ShareLink } from '../api';
import { useEpisodeName } from '../components/episode';
import ShareOverview from '../components/ShareOverview';
import ClaimExport from '../components/ClaimExport';
import { useProfiles } from '../profiles';
import { buildOverview, defaultShareName } from '../share-overview';
import { summaryOf } from 'spine-core/share-overview';
import { LANGUAGES, languageChoice, useI18n } from '../i18n';
import { useAuth } from '../auth';
import { Combobox } from '../components/Combobox';
import { LIFETIMES } from '../lifetimes';
import { documentTitle, tagName, tagOptions } from '../titles';
import { useListTitles, useTerms } from '../useListTitles';
import { DocumentPicker } from './ShareLinks';

const input = 'w-full text-sm border border-gray-200 rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-brand-500';
const label = 'block text-xs font-medium text-gray-500 mb-1';
const primary = 'bg-brand-600 text-white rounded px-4 py-2 text-sm font-medium hover:bg-brand-700 disabled:opacity-50';

type What = '' | 'all' | 'date_range' | 'tag' | 'episode' | 'document_ids';

/** What the new link's row on the Share page is told: which link was just made, how many documents it shares, and whether requests are mailed. */
export interface MadeLink { made: string; count: number; mail: boolean | null }

/** A name for the link from what it shares, so it is never asked for before it can be made: "Everything", "2025", "Jan to Jun 2025", a tag, a stay, a document "+2 more". */
export function autoLabel(what: What, parts: { from: string; to: string; tag: string; stays: string[]; titles: string[] }, t: ReturnType<typeof useI18n>['t'], lang: string): string {
  if (what === 'all') return t('Everything');
  if (what === 'tag') return parts.tag;
  if (what === 'episode') return parts.stays.length > 1 ? t('{first} +{n} more', { first: parts.stays[0] ?? '', n: parts.stays.length - 1 }) : parts.stays[0] ?? '';
  if (what === 'document_ids') return parts.titles.length > 1 ? t('{first} +{n} more', { first: parts.titles[0] ?? '', n: parts.titles.length - 1 }) : parts.titles[0] ?? '';
  if (what === 'date_range' && parts.from) {
    const to = parts.to || new Date().toISOString().slice(0, 10);
    const [fy, ty] = [parts.from.slice(0, 4), to.slice(0, 4)];
    if (parts.from.slice(5) === '01-01' && to.slice(5) === '12-31' && fy === ty) return fy;
    const month = (iso: string, year: boolean) => new Intl.DateTimeFormat(lang, { month: 'short', ...(year ? { year: 'numeric' } : {}), timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
    return fy === ty ? `${t('{from} to {to}', { from: month(parts.from, false), to: month(to, false) })} ${fy}` : t('{from} to {to}', { from: month(parts.from, true), to: month(to, true) });
  }
  return '';
}

/** The reader's language a new link starts with: the newest link's (the same doctor is the likely next reader), else the account's. */
export const readerLanguage = (newest: Pick<ShareLink, 'language'> | undefined, account: string | null | undefined): string => (newest ? newest.language ?? '' : account ?? '');

/**
 * A new link, in three questions, one a screen, in the order a person thinks of them: what, for whom, how careful (DESIGN-6 section 1).
 * "Back" keeps the answers; leaving keeps nothing; every new link starts with nothing chosen but the reader's language, which is the newest
 * link's. A link started from a doctor's page arrives with "Documents I pick" filled. It ends on the Share page, the new link open at the top.
 */
export default function NewShareLink() {
  const { t, tn, lang } = useI18n();
  const terms = useTerms();
  const navigate = useNavigate();
  // Opened from a doctor's page, or from the assistant's card ("More choices", with its language and name).
  const sent = useLocation().state as { documentIds?: string[]; files?: boolean; language?: string; label?: string } | null;
  const [step, setStep] = useState(1);
  const [what, setWhat] = useState<What>(sent?.documentIds?.length ? 'document_ids' : '');
  const [ids, setIds] = useState<string[]>(sent?.documentIds ?? []);
  const [tag, setTag] = useState('');
  const [stayIds, setStayIds] = useState<string[]>([]);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [files, setFiles] = useState(!!sent?.files);

  const { language: accountLanguage } = useAuth();
  const [language, setLanguage] = useState<string | null>(sent?.language ?? null);
  const [about, setAbout] = useState({ showName: true, name: '', note: '', includeNow: false });
  const [preview, setPreview] = useState(false);
  const [hours, setHours] = useState(168);
  const [scans, setScans] = useState(false);
  const [keep, setKeep] = useState(false);
  const [ask, setAsk] = useState(false);
  const [approval, setApproval] = useState(false);
  const [name, setName] = useState<string | null>(sent?.label ?? null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');

  const [docs, setDocs] = useState<Document[] | null>(null);
  const [tags, setTags] = useState<Array<{ id: number; name: string }>>([]);
  const [stays, setStays] = useState<Episode[]>([]);
  const stayName = useEpisodeName(stays);
  const [proposed, setProposed] = useState(0);
  const [tagged, setTagged] = useState<number | null>(null);
  const [card, setCard] = useState<import('spine-core/emergency').CardContent | null>(null);
  const [cardDay, setCardDay] = useState('');
  const { people } = useProfiles(true);

  useEffect(() => {
    api.documents.listAll().then(setDocs).catch(() => setDocs([]));
    api.tags.list().then(setTags).catch(() => {});
    api.episodes.list('confirmed').then(setStays).catch(() => {});
    api.episodes.list('proposed').then(list => setProposed(list.length)).catch(() => {});
    api.emergency.get().then(v => { setCard(v.card); setCardDay((v.updated_at ?? '').slice(0, 10)); }).catch(() => undefined);
    api.share.list().then((links: ShareLink[]) => setLanguage(l => l ?? readerLanguage(links[0], accountLanguage))).catch(() => setLanguage(l => l ?? readerLanguage(undefined, accountLanguage)));
  }, [accountLanguage]);
  useEffect(() => {
    setTagged(null);
    if (what === 'tag' && tag) api.documents.listAll({ tag }).then(list => setTagged(list.length)).catch(() => {});
  }, [what, tag]);

  const personName = people?.profiles.find(p => p.id === people.current)?.name ?? '';
  useEffect(() => { setAbout(a => (a.name ? a : { ...a, name: defaultShareName(card?.name, personName) })); }, [card, personName]);
  const cardHasNow = summaryOf(card) !== null;
  const overview = buildOverview(about, card, cardDay);

  const until = to || new Date().toISOString().slice(0, 10);
  const inRange = docs && from ? docs.filter(d => d.doc_date && d.doc_date >= from && d.doc_date <= until).length : null;
  const inStays = new Set(stays.filter(e => stayIds.includes(e.id)).flatMap(e => e.document_ids)).size;
  const count = what === '' ? null : what === 'all' ? docs?.length ?? null : what === 'tag' ? (tag ? tagged : null) : what === 'document_ids' ? ids.length : what === 'episode' ? inStays : inRange;
  const chosen = what === 'all' || (what === 'tag' && !!tag) || (what === 'document_ids' && ids.length > 0) || (what === 'episode' && stayIds.length > 0) || (what === 'date_range' && !!from && from <= until);
  const ready = chosen && (count ?? 0) > 0;
  const scopeValue = what === 'tag' ? tag : what === 'document_ids' ? ids : what === 'episode' ? stayIds : what === 'date_range' ? { from, to: until } : undefined;

  const picked = useMemo(() => (docs ?? []).filter(d => ids.includes(d.id)), [docs, ids]);
  const { titleOf } = useListTitles(picked.map(d => d.id), false);
  const suggested = autoLabel(what, {
    from, to, tag: tagName(tag, t, terms.tag),
    stays: stays.filter(e => stayIds.includes(e.id)).map(e => stayName(e)),
    titles: picked.map(d => documentTitle({ ...d, title: titleOf(d) }, t)),
  }, t, lang);

  const create = async () => {
    if (!ready) return;
    setCreating(true); setError('');
    try {
      const result = await api.share.create({
        label: (name ?? suggested).trim().slice(0, 80) || undefined, scope: what as Exclude<What, ''>, scope_value: scopeValue, expires_hours: hours,
        include_scans: scans, allow_download: scans && keep, language: language || null, require_approval: approval, allow_chat: ask, overview,
      });
      navigate('/share', { state: { made: result.id, count: count ?? 0, mail: result.approval_mail } satisfies MadeLink });
    } catch (err) {
      const plan = planRefusal(err);
      // The choice matched documents when it was made and none now (one set aside meanwhile): said as step one says it.
      const nothing = err instanceof ApiError && err.code === 'nothing_to_share';
      setError(plan ? t(plan) : nothing ? t('Nothing matches yet, so there is nothing to share.') : err instanceof Error ? err.message : t('Could not create the link'));
      const need = planNeed(err);
      if (need) requestUpgrade({ need });
    } finally { setCreating(false); }
  };

  const header = (title: string) => (
    <>
      <div className="mb-4 flex items-center justify-between text-sm">
        <button type="button" onClick={() => (step === 1 ? navigate('/share') : setStep(s => s - 1))} className="text-brand-600 hover:underline">← {t('New link')}</button>
        <span className="text-gray-500">{t('{step} of 3', { step })}</span>
      </div>
      <h1 className="font-display text-[1.75rem] leading-tight font-normal text-gray-900 mb-5">{title}</h1>
    </>
  );
  const choice = (value: What, text: string, extra?: React.ReactNode) => (
    <label className="flex items-start gap-3 py-2 text-sm text-gray-800">
      <input type="radio" name="what" checked={what === value} onChange={() => setWhat(value)} className="mt-1" />
      <span className="min-w-0 flex-1">{text}{extra}</span>
    </label>
  );
  const tick = (checked: boolean, set: (v: boolean) => void, text: string, why: string, disabled = false) => (
    <label className={`flex items-start gap-2 text-sm ${disabled ? 'text-gray-500' : 'text-gray-700'}`}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={e => set(e.target.checked)} className="mt-0.5" />
      <span className="min-w-0 flex-1">{text}{checked && why && <span className="block text-xs text-gray-500">{why}</span>}</span>
    </label>
  );

  if (step === 1) return (
    <div className="max-w-2xl mx-auto">
      {header(t('What do you want to share?'))}
      <div className="bg-white border border-gray-200 rounded-lg p-5">
        <div role="radiogroup" aria-label={t('What do you want to share?')} className="divide-y divide-gray-100">
          {choice('all', t('Everything'), docs && <span className="float-right text-xs text-gray-500">{tn(docs.length, '{n} document', '{n} documents')}</span>)}
          {choice('date_range', t('A period'))}
          {what === 'date_range' && (
            <div className="grid grid-cols-2 gap-3 pb-3 pl-7">
              <div><label htmlFor="s-from" className={label}>{t('From')}</label><DateInput id="s-from" placeholder="YYYY-MM-DD" value={from} max={to || undefined} onChange={setFrom} className={input} /></div>
              <div><label htmlFor="s-to" className={label}>{t('To')}</label><DateInput id="s-to" placeholder="YYYY-MM-DD" value={to} min={from || undefined} onChange={setTo} className={input} /></div>
            </div>
          )}
          {choice('tag', t('A tag'))}
          {what === 'tag' && (
            <div className="pb-3 pl-7">
              {tags.length === 0 ? <p className="text-sm text-gray-500">{t('No tags yet. They are added as documents are read.')}</p>
                : <Combobox id="s-tag" ariaLabel={t('A tag')} value={tag} onChange={setTag} className={input} placeholder={t('Choose a tag…')} options={tagOptions(tags.map(x => x.name), t, terms.tag)} />}
            </div>
          )}
          {(stays.length > 0 || proposed > 0) && choice('episode', t('A hospital stay or visit'))}
          {what === 'episode' && (
            <div className="space-y-1 pb-3 pl-7">
              {stays.map(e => (
                <label key={e.id} className="flex items-center gap-2 text-sm text-gray-700">
                  <input type="checkbox" checked={stayIds.includes(e.id)} onChange={ev => setStayIds(prev => (ev.target.checked ? [...prev, e.id] : prev.filter(x => x !== e.id)))} />
                  <span className="truncate">{stayName(e)}</span>
                  <span className="text-xs text-gray-500 shrink-0">{tn(e.document_ids.length, '{n} document', '{n} documents')}</span>
                </label>
              ))}
              <p className="text-xs text-gray-500">{t('The link shares what the episode holds when its copy is made, and your device makes the copy again while it is open, so a document added to the episode later is shared once that has happened.')}</p>
              {proposed > 0 && <p className="text-xs text-gray-500">{tn(proposed, '{n} more is proposed and not confirmed yet.', '{n} more are proposed and not confirmed yet.')} <Link to="/episodes" className="text-brand-600 hover:underline">{t('Confirm them on Episodes')}</Link></p>}
            </div>
          )}
          {choice('document_ids', t('Documents I pick'))}
          {what === 'document_ids' && (
            <div className="pb-3">{docs === null ? <p className="text-sm text-gray-500">{t('Loading…')}</p> : <DocumentPicker docs={docs} chosen={ids} onChange={setIds} />}</div>
          )}
        </div>

        <div className="mt-4 space-y-1 text-sm" role="status">
          {count !== null && count > 0 && <p className="text-gray-700">{tn(count, 'This shares {n} document.', 'This shares {n} documents.')} <span className="text-gray-500">{t('The notes you wrote on them go too.')}</span></p>}
          {chosen && count === 0 && <p className="text-gray-700">{t('Nothing matches yet, so there is nothing to share.')}</p>}
        </div>
        <div className="mt-4">
          <button type="button" disabled={!ready} onClick={() => setStep(2)} className={primary}>{t('Next: who reads it')}</button>
          {!chosen && <p className="mt-1 text-xs text-gray-500">{t('Choose what to share first.')}</p>}
        </div>
        <div className="mt-5">
          {files
            ? <ClaimExport scope={what} scopeValue={scopeValue} ready={ready} language={language ?? ''} name={overview?.by} />
            : <button type="button" onClick={() => setFiles(true)} className="text-sm text-brand-600 hover:underline">{t('Or download these as files')}</button>}
        </div>
      </div>
    </div>
  );

  if (step === 2) return (
    <div className="max-w-2xl mx-auto">
      {header(t('Who reads it?'))}
      <div className="bg-white border border-gray-200 rounded-lg p-5 space-y-4">
        <div>
          <label htmlFor="s-lang" className={label}>{t('They read in')}</label>
          <Combobox
            id="s-lang" ariaLabel={t('They read in')} value={language ?? ''} onChange={setLanguage} className={input}
            options={[{ value: '', label: t('Not set: the reader chooses') }, ...LANGUAGES.map(l => ({ value: l.code, label: languageChoice(l.code, lang) }))]}
          />
          <p className="text-xs text-gray-500 mt-1">{t('The reader can still switch language on the page. Extracted details and your notes are translated by the model provider.')}</p>
        </div>
        <div>
          <label htmlFor="s-note" className={label}>{t('A note for them (optional)')}</label>
          <textarea id="s-note" rows={2} maxLength={300} value={about.note} onChange={e => setAbout(a => ({ ...a, note: e.target.value }))} placeholder={t('e.g. Thyroid results, for a new endocrinologist')} className={input} />
        </div>
        {tick(about.showName, v => setAbout(a => ({ ...a, showName: v })), t('Show my name'), '')}
        {about.showName && <input aria-label={t('Name shown to the doctor')} placeholder={t('Your name, as the doctor knows it')} value={about.name} maxLength={120} onChange={e => setAbout(a => ({ ...a, name: e.target.value }))} className={input} />}
        {about.showName && !about.name.trim() && <p className="text-xs text-gray-500">{t('Your name is kept in your profile, once, and starts here.')}{' '}<Link to={people ? `/people/${people.current}` : '/profiles'} className="text-brand-600 hover:underline">{t('Add it to your profile')}</Link></p>}
        {tick(about.includeNow && cardHasNow, v => setAbout(a => ({ ...a, includeNow: v })), t('Add what I take and have now, from my profile'), t('From your profile, in your own words. The link shows it as you last saved it, and follows your changes.'), !cardHasNow)}
        {!cardHasNow && <p className="text-xs text-gray-500 pl-6">{t('Nothing is written in your profile yet.')} <Link to="/emergency" className="text-brand-600 hover:underline">{t('Write it')}</Link></p>}
        <div>
          <button type="button" onClick={() => setPreview(p => !p)} aria-expanded={preview} className="text-sm text-brand-600 hover:underline">{t('See what they will see')}</button>
          {preview && (
            <div className="mt-3">
              <ShareOverview overview={overview} createdAt={new Date().toISOString()} expiresAt={new Date(Date.now() + hours * 3_600_000).toISOString()} count={count ?? 0} years={null} />
              <p className="text-xs text-gray-500">{t('This is only a preview: nothing has been made or sent.')}</p>
            </div>
          )}
        </div>
        <button type="button" onClick={() => setStep(3)} className={primary}>{t('Next: how careful')}</button>
      </div>
    </div>
  );

  return (
    <div className="max-w-2xl mx-auto">
      {header(t('How careful?'))}
      <div className="bg-white border border-gray-200 rounded-lg p-5 space-y-4">
        <div>
          <label htmlFor="s-hours" className={label}>{t('It ends in')}</label>
          <Combobox id="s-hours" ariaLabel={t('It ends in')} value={String(hours)} onChange={v => setHours(parseInt(v))} wrapperClassName="relative w-48" options={LIFETIMES.map(l => ({ value: String(l.hours), label: t(l.label) }))} />
        </div>
        {tick(scans, setScans, t('With the scans of the pages'), t("The recipient also sees the page images. A scan shows everything on the page, including the patient's ID number and phone, which the extracted details leave out. Off by default."))}
        {scans && <div className="pl-6">{tick(keep, setKeep, t('They can download the pages'), t('They can keep a PDF of each document’s pages, which outlives the link. Off unless you tick it.'))}</div>}
        {tick(ask, setAsk, t('They can ask questions about it'), t("The recipient can ask an AI assistant about the documents in this link, and only those. Each question sends their words, parts of those documents (including your notes on them) and this link's label to the model provider. Nothing they ask is kept. The copy they hold then also contains the text of every shared page as printed, with names and numbers, which the extracted details leave out. Off by default."))}
        {tick(approval, setApproval, t('Ask me before anyone opens it'), t('Whoever opens the link must ask, and you approve or deny from your account. You are emailed when someone asks. Only the browser you approve can read it: the link copied elsewhere shows nothing.'))}
        <p className="text-sm text-gray-600">{t('Whoever opens the link can copy or photograph what they see.')}</p>
        <div>
          <label htmlFor="s-label" className={label}>{t('A name for this link')}</label>
          <input id="s-label" type="text" maxLength={80} value={name ?? suggested} onChange={e => setName(e.target.value)} className={input} />
          <p className="text-xs text-gray-500 mt-1">{t('Your recipient’s page does not show it, but it is kept in the link’s copy and, if they can ask questions, sent to the AI model with each one.')}</p>
        </div>
        <button type="button" disabled={creating || !ready} onClick={() => void create()} className={primary}>{creating ? t('Creating…') : t('Create link')}</button>
        {error && <p className="text-xs text-red-700" role="alert">{error}</p>}
      </div>
    </div>
  );
}
