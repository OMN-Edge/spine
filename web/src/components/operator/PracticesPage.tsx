import { useCallback, useEffect, useState } from 'react';
import { api, type KeptFraud, type PracticeFlag, type WaitingPractice } from '../../api';
import { appFetch } from '../../core/client';
import { useI18n } from '../../i18n';
import { useFormat } from '../../format';
import { action } from '../buttons';
import { Loading } from '../ui';

/**
 * Every practice waits here before it opens (docs/doctors.md, SECURITY.md M-60). Someone with the support job opens the certificate the doctor gave,
 * reads what the dentists' register said of the number (or opens a physician's address), compares the names, reads the flags (the same number or
 * certificate on another account, a deleted one or a fraud), and opens the practice, declines it with a reason the doctor reads, or declines it as
 * a fraud, which keeps what it gave until the doctor whose name it used asks for it to be deleted. Nothing here says a doctor is who they claim; it
 * keeps out what plainly is not a doctor.
 */
export default function PracticesPage() {
  const { t } = useI18n();
  const format = useFormat();
  const [list, setList] = useState<WaitingPractice[] | null>(null);
  const [frauds, setFrauds] = useState<KeptFraud[] | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(() => {
    void api.practice.waiting().then(r => setList(r.practices)).catch(() => setError(t('Could not load this page.')));
    void api.practice.frauds().then(r => setFrauds(r.frauds)).catch(() => setError(t('Could not load this page.')));
  }, [t]);
  useEffect(load, [load]);
  return (
    <div>
      <h1 className="font-display text-2xl text-gray-900">{t('Practices waiting')}</h1>
      <p className="mt-1 max-w-2xl text-sm text-gray-600">{t('Open the certificate and the register entry each doctor gave, compare the names, read the flags, and open the practice or say why not. The doctor is mailed either way.')}</p>
      {error && <p role="alert" className="mt-3 text-sm text-red-600">{error}</p>}
      {list === null ? <Loading className="mt-4 text-sm text-gray-500" /> : list.length === 0 ? (
        <p className="mt-6 text-sm text-gray-600">{t('Nothing waits.')}</p>
      ) : (
        <ul className="mt-6 space-y-4">{list.map(p => <Waiting key={p.user_id} p={p} format={format} onDone={load} />)}</ul>
      )}
      <h2 className="mt-10 font-display text-xl text-gray-900">{t('Kept as frauds')}</h2>
      <p className="mt-1 max-w-2xl text-sm text-gray-600">{t('What a practice declined as a fraud gave, kept after its account is deleted. Delete one only when the doctor whose name it used asks for it.')}</p>
      {frauds === null ? <Loading className="mt-4 text-sm text-gray-500" /> : frauds.length === 0 ? (
        <p className="mt-4 text-sm text-gray-600">{t('None kept.')}</p>
      ) : (
        <ul className="mt-4 space-y-3">{frauds.map(f => <Fraud key={f.id} f={f} format={format} onDone={load} />)}</ul>
      )}
    </div>
  );
}

const CERTIFICATE_TYPES = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];

/** Opens a certificate's file in a tab of its own: fetched with the session, shown from a `blob:` address, never as a page of this site. */
function CertificateButton({ of, label }: { of: { userId: string } | { trailId: string }; label: string }) {
  const { t } = useI18n();
  const [error, setError] = useState('');
  const open = async () => {
    setError('');
    const tab = window.open('', '_blank');
    if (tab) tab.opener = null;
    try {
      const res = await appFetch(api.practice.certificateUrl(of));
      if (!res.ok) throw new Error(String(res.status));
      // The page's own address space: the blob is only ever a PDF or a picture, whatever the server said, so nothing in it runs as this site.
      const type = res.headers.get('content-type')?.split(';')[0].trim() ?? '';
      if (!CERTIFICATE_TYPES.includes(type)) throw new Error('not a certificate');
      const url = URL.createObjectURL(new Blob([await res.arrayBuffer()], { type }));
      if (tab) tab.location.href = url; else window.location.assign(url);
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch {
      tab?.close();
      setError(t('The certificate could not be opened.'));
    }
  };
  return <span><button type="button" onClick={() => void open()} className="text-brand-700 underline">{label}</button>{error && <span role="alert" className="ml-2 text-red-600">{error}</span>}</span>;
}

/** What a flag says: whose entry it is, in what state, and what matched. */
function Flag({ f, format }: { f: PracticeFlag; format: ReturnType<typeof useFormat> }) {
  const { t } = useI18n();
  const state = { open: t('open'), review: t('waiting'), draft: t('being written'), declined: t('declined'), deleted: t('account deleted'), fraud: t('declined as a fraud') }[f.state];
  const why = f.why.includes('number') && f.why.includes('certificate') ? t('the same number and the same certificate') : f.why.includes('certificate') ? t('the same certificate') : t('the same number');
  return (
    <li className="text-sm text-gray-900">
      {t('{name}, {state}: {why}', { name: f.name || t('no name'), state, why })}
      <span className="text-gray-500">{f.email ? ` · ${f.email}` : ''} · {format.date(f.at)}</span>
      {f.profile && <> · <a href={f.profile} target="_blank" rel="noreferrer" className="text-brand-700 underline">{t('profile')}</a></>}
      {f.certificate && <> · <CertificateButton of={{ trailId: f.trail_id }} label={t('kept certificate')} /></>}
    </li>
  );
}

function Waiting({ p, format, onDone }: { p: WaitingPractice; format: ReturnType<typeof useFormat>; onDone: () => void }) {
  const { t } = useI18n();
  const [declining, setDeclining] = useState<null | 'declined' | 'fraud'>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const decide = async (decision: 'open' | 'declined' | 'fraud') => {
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
        <dt className="text-gray-500">{t('Certificate')}</dt>
        <dd className="text-gray-900">{p.certificate ? <CertificateButton of={{ userId: p.user_id }} label={t('Open the certificate ({date})', { date: format.date(p.certificate.uploaded_at) })} /> : t('None given')}</dd>
        <dt className="text-gray-500">{t('Register')}</dt><dd className="text-gray-900">{(p.register.body ?? '').toUpperCase()} {p.register.number}</dd>
        {lookUp && <><dt className="text-gray-500">{t('Where to look')}</dt><dd className="min-w-0 break-all"><a href={lookUp} target="_blank" rel="noreferrer noopener" className="text-brand-700 underline">{lookUp}</a></dd></>}
        <dt className="text-gray-500">{t('The register said')}</dt>
        <dd className="text-gray-900">{p.register.found
          ? <>{t('{name}, {college}, {status}', { name: p.register.found.name, college: p.register.found.college, status: p.register.found.status })}{' '}<span className={p.register.same_name ? 'text-gray-600' : 'font-medium text-red-700'}>{p.register.same_name ? t('(the same name)') : t('(another name)')}</span></>
          : p.register.body === 'cmsr' && p.register.asked ? t('Nothing for this number') : t('Not asked: a person looks')}</dd>
      </dl>
      {p.flags.length > 0 && (
        <div className="mt-3 rounded border border-red-200 bg-red-50 p-3">
          <p className="text-sm font-medium text-red-800">{t('Seen before on another account')}</p>
          <ul className="mt-1 space-y-1">{p.flags.map(f => <Flag key={f.trail_id} f={f} format={format} />)}</ul>
        </div>
      )}
      <p className="mt-2 text-sm"><a href={p.profile} target="_blank" rel="noreferrer" className="text-brand-700 underline">{t('The profile as written')}</a></p>
      {declining && (
        <div className="mt-3">
          <label htmlFor={`why-${p.user_id}`} className="block text-sm text-gray-700">{t('Why, in words the doctor reads')}</label>
          <textarea id={`why-${p.user_id}`} rows={2} maxLength={500} value={note} onChange={e => setNote(e.target.value)} className="mt-1 w-full rounded border border-gray-300 px-3 py-2" />
          {declining === 'fraud' && <p className="mt-1 text-xs text-gray-600">{t('Keeps the certificate, the account’s address and the profile, even after the account is deleted, and ends every connection the practice has.')}</p>}
        </div>
      )}
      {error && <p role="alert" className="mt-2 text-sm text-red-600">{error}</p>}
      <div className="mt-3 flex flex-wrap gap-2">
        {declining ? (
          <>
            <button type="button" disabled={busy || !note.trim()} onClick={() => void decide(declining)} className={action({ kind: 'danger', size: 'sm' })}>{declining === 'fraud' ? t('Decline as a fraud') : t('Decline')}</button>
            <button type="button" onClick={() => setDeclining(null)} className={action({ kind: 'outlined', size: 'sm' })}>{t('Cancel')}</button>
          </>
        ) : (
          <>
            <button type="button" disabled={busy} onClick={() => void decide('open')} className={action({ size: 'sm' })}>{t('Open the practice')}</button>
            <button type="button" onClick={() => setDeclining('declined')} className={action({ kind: 'outlined', size: 'sm' })}>{t('Decline, with a reason')}</button>
            <button type="button" onClick={() => setDeclining('fraud')} className={action({ kind: 'outlined', size: 'sm' })}>{t('Decline as a fraud')}</button>
          </>
        )}
      </div>
    </li>
  );
}

/** One fraud kept: what it gave, and deleting it when the doctor whose name it used asks. */
function Fraud({ f, format, onDone }: { f: KeptFraud; format: ReturnType<typeof useFormat>; onDone: () => void }) {
  const { t } = useI18n();
  const [sure, setSure] = useState(false);
  const [error, setError] = useState('');
  const forget = async () => {
    try { await api.practice.forgetFraud(f.id); onDone(); } catch { setError(t('It was not saved. Check your connection and try again.')); }
  };
  return (
    <li className="rounded-lg border border-gray-200 bg-white p-4 text-sm">
      <p className="font-medium text-gray-900">{f.name || t('no name')} <span className="font-normal text-gray-600">{f.register.body.toUpperCase()} {f.register.number}</span></p>
      <p className="text-gray-600">{[f.email, f.account_gone ? t('account deleted') : null, format.date(f.at)].filter(Boolean).join(' · ')}</p>
      {f.note && <p className="mt-1 text-gray-800">{f.note}</p>}
      <p className="mt-2 flex flex-wrap items-center gap-3">
        {f.certificate && <CertificateButton of={{ trailId: f.id }} label={t('Open the kept certificate')} />}
        {sure
          ? <><button type="button" onClick={() => void forget()} className="font-medium text-red-600 hover:underline">{t('Delete it for good')}</button><button type="button" onClick={() => setSure(false)} className="text-gray-500 hover:underline">{t('Cancel')}</button></>
          : <button type="button" onClick={() => setSure(true)} className="text-gray-500 hover:underline">{t('Delete, at the doctor’s request')}</button>}
      </p>
      {error && <p role="alert" className="mt-2 text-red-600">{error}</p>}
    </li>
  );
}
