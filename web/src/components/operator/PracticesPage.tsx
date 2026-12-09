import { useCallback, useEffect, useState } from 'react';
import { api, type WaitingPractice } from '../../api';
import { useI18n } from '../../i18n';
import { useFormat } from '../../format';
import { action } from '../buttons';
import { Loading } from '../ui';

/**
 * Practices that did not open by themselves (docs/doctors.md, SECURITY.md M-60): every physician, whose register Spine may not ask by itself, and a
 * dentist whose number the register did not answer, or answered under another name or not as active. Someone with the support job opens the
 * address or looks the number up, compares the name, and opens the practice or declines it with a reason the doctor reads. Nothing here says a
 * doctor is who they claim; it keeps out what plainly is not a doctor.
 */
export default function PracticesPage() {
  const { t } = useI18n();
  const format = useFormat();
  const [list, setList] = useState<WaitingPractice[] | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(() => { void api.practice.waiting().then(r => setList(r.practices)).catch(() => setError(t('Could not load this page.'))); }, [t]);
  useEffect(load, [load]);
  return (
    <div>
      <h1 className="font-display text-2xl text-gray-900">{t('Practices waiting')}</h1>
      <p className="mt-1 max-w-2xl text-sm text-gray-600">{t('Open the register entry each doctor gave, compare the name with the one on the profile, and open the practice or say why not. The doctor is mailed either way.')}</p>
      {error && <p role="alert" className="mt-3 text-sm text-red-600">{error}</p>}
      {list === null ? <Loading className="mt-4 text-sm text-gray-500" /> : list.length === 0 ? (
        <p className="mt-6 text-sm text-gray-600">{t('Nothing waits.')}</p>
      ) : (
        <ul className="mt-6 space-y-4">{list.map(p => <Waiting key={p.user_id} p={p} format={format} onDone={load} />)}</ul>
      )}
    </div>
  );
}

function Waiting({ p, format, onDone }: { p: WaitingPractice; format: ReturnType<typeof useFormat>; onDone: () => void }) {
  const { t } = useI18n();
  const [declining, setDeclining] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const decide = async (decision: 'open' | 'declined') => {
    setBusy(true);
    setError('');
    try { await api.practice.decide(p.user_id, decision, note.trim()); onDone(); } catch { setError(t('It was not saved. Check your connection and try again.')); } finally { setBusy(false); }
  };
  const lookUp = p.register.body === 'cmsr' && p.register.number ? `https://cmsr.ro/membri2/result.php?nume=&prenume=&colegiu=&cod_ru=${encodeURIComponent(p.register.number)}` : p.register.link;
  return (
    <li className="rounded-lg border border-gray-200 bg-white p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="font-medium text-gray-900">{`${p.title} ${p.name}`.trim()} <span className="text-sm font-normal text-gray-600">{p.practises}</span></p>
        {p.register.at && <p className="text-xs text-gray-500">{t('Given {when}', { when: format.dateTime(p.register.at) })}</p>}
      </div>
      <p className="text-sm text-gray-600">{p.email}{p.places[0] ? `, ${p.places[0]}` : ''}</p>
      <dl className="mt-3 grid grid-cols-[8rem_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
        <dt className="text-gray-500">{t('Register')}</dt><dd className="text-gray-900">{(p.register.body ?? '').toUpperCase()} {p.register.number}</dd>
        {lookUp && <><dt className="text-gray-500">{t('Where to look')}</dt><dd className="min-w-0 break-all"><a href={lookUp} target="_blank" rel="noreferrer noopener" className="text-brand-700 underline">{lookUp}</a></dd></>}
        <dt className="text-gray-500">{t('The register said')}</dt>
        <dd className="text-gray-900">{p.register.found ? t('{name}, {college}, {status}', { name: p.register.found.name, college: p.register.found.college, status: p.register.found.status }) : p.register.body === 'cmsr' && p.register.asked ? t('Nothing for this number') : t('Not asked: a person looks')}</dd>
      </dl>
      <p className="mt-2 text-sm"><a href={p.profile} target="_blank" rel="noreferrer" className="text-brand-700 underline">{t('The profile as written')}</a></p>
      {declining && (
        <div className="mt-3">
          <label htmlFor={`why-${p.user_id}`} className="block text-sm text-gray-700">{t('Why, in words the doctor reads')}</label>
          <textarea id={`why-${p.user_id}`} rows={2} maxLength={500} value={note} onChange={e => setNote(e.target.value)} className="mt-1 w-full rounded border border-gray-300 px-3 py-2" />
        </div>
      )}
      {error && <p role="alert" className="mt-2 text-sm text-red-600">{error}</p>}
      <div className="mt-3 flex flex-wrap gap-2">
        {!declining && <button type="button" disabled={busy} onClick={() => void decide('open')} className={action({ size: 'sm' })}>{t('Open the practice')}</button>}
        {declining
          ? <><button type="button" disabled={busy || !note.trim()} onClick={() => void decide('declined')} className={action({ kind: 'danger', size: 'sm' })}>{t('Decline')}</button><button type="button" onClick={() => setDeclining(false)} className={action({ kind: 'outlined', size: 'sm' })}>{t('Cancel')}</button></>
          : <button type="button" onClick={() => setDeclining(true)} className={action({ kind: 'outlined', size: 'sm' })}>{t('Decline, with a reason')}</button>}
      </div>
    </li>
  );
}
